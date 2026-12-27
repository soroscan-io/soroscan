import { queryOptions } from "@tanstack/react-query";
import { chainNow } from "@/lib/clock";
import { decimalToStroops, stroopsToDecimal } from "@/lib/format";
import {
  fetchAccount,
  fetchAssetStats,
  fetchBestSale,
  fetchCandles,
  fetchTrades,
  type AssetRef,
} from "@/lib/horizon/client";
import {
  isSameAsset,
  periodOf,
  tokenHistory,
  USDC,
  usdcHistory,
  XLM,
  xlmHistory,
  type PriceRange,
} from "@/lib/market";
import type { NetworkId } from "@/lib/network";
import { fetchSameCode, mostHeldFirst } from "@/lib/same-code";

const FRESH = 60_000; // prices move, but nobody trades by this page

const MOST_PARTS = 1000n;
const LEAST_PRECISE = 10_000n; // stroops, or the price of a part is too coarse

/** Tokens are only worth something where real money is. */
export function hasMarket(network: NetworkId): boolean {
  return network === "mainnet";
}

function keyOf({ code, issuer }: AssetRef): string {
  return issuer === undefined ? code : `${code}-${issuer}`;
}

function candlesQuery(
  network: NetworkId,
  base: AssetRef,
  counter: AssetRef,
  range: PriceRange,
) {
  return queryOptions({
    queryKey: [
      network,
      "horizon",
      "candles",
      keyOf(base),
      keyOf(counter),
      range,
    ],
    queryFn: ({ signal }) =>
      fetchCandles(network, base, counter, periodOf(range, chainNow()), signal),
    staleTime: FRESH,
  });
}

// Stellar's own foundation destroyed this XLM in 2019: the account that
// holds it has no key left that could sign for it
const DESTROYED = "GALAXYVOIDAOPZTDLHILAJQKCVVFMD4IKLXLSZV5YHO7VY74IWZILUTO";

/** The XLM a ledger still counts although nobody can ever move it. */
export function destroyedXlmQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "horizon", "destroyed-xlm"],
    queryFn: async ({ signal }) => {
      if (!hasMarket(network)) {
        return 0n;
      }
      const { balances } = await fetchAccount(network, DESTROYED, signal);
      const xlm = balances.find(({ asset_type }) => asset_type === "native");
      return decimalToStroops(xlm?.balance ?? "") ?? 0n;
    },
    staleTime: 60 * FRESH,
  });
}

/**
 * What an asset cost over time on the exchange built into the network. Where
 * it is traded the most is found out, unless that is known.
 */
export function priceQuery(
  network: NetworkId,
  asset: AssetRef,
  range: PriceRange,
  against?: AssetRef,
) {
  return queryOptions({
    queryKey: [
      network,
      "price",
      keyOf(asset),
      range,
      against === undefined ? "any" : keyOf(against),
    ],
    queryFn: async ({ client }) => {
      const read = (base: AssetRef, counter: AssetRef) =>
        client.fetchQuery(candlesQuery(network, base, counter, range));
      const readSide = (counter: AssetRef) =>
        against === undefined || isSameAsset(against, counter)
          ? read(asset, counter)
          : [];
      const xlm = read(XLM, USDC);
      if (isSameAsset(asset, XLM)) {
        return xlmHistory(await xlm);
      }
      if (isSameAsset(asset, USDC)) {
        return usdcHistory(await xlm);
      }
      const [inUsdc, inXlm, xlmInUsdc] = await Promise.all([
        readSide(USDC),
        readSide(XLM),
        xlm,
      ]);
      return tokenHistory({ inUsdc, inXlm, xlm: xlmInUsdc });
    },
    staleTime: FRESH,
  });
}

export function tradesQuery(
  network: NetworkId,
  asset: AssetRef,
  counter: AssetRef,
  limit: number,
) {
  return queryOptions({
    queryKey: [network, "horizon", "trades", keyOf(asset), keyOf(counter)],
    queryFn: ({ signal }) =>
      fetchTrades(network, asset, counter, limit, signal),
    staleTime: FRESH,
  });
}

/**
 * What an amount is worth in USDC, or null when nobody buys it.
 *
 * A token that is only traded on the network's own exchange is worth what
 * all of it brings there at once, so that nobody can make a balance look
 * valuable with one small trade. A well known one has buyers elsewhere too,
 * so for that the price of a small part holds for all of it.
 *
 * @param holder - who has it. Paying with a token of its own making, it would
 * only buy from itself, so that is no price.
 */
export function worthQuery(
  network: NetworkId,
  asset: AssetRef,
  amount: bigint,
  isWellKnown: boolean,
  holder: string,
) {
  const precise = amount / LEAST_PRECISE;
  const parts =
    !isWellKnown || precise < 1n
      ? 1n
      : precise > MOST_PARTS
        ? MOST_PARTS
        : precise;
  return queryOptions({
    queryKey: [
      network,
      "horizon",
      "worth",
      keyOf(asset),
      String(amount),
      isWellKnown,
      holder,
    ],
    queryFn: async ({ signal }) => {
      if (amount === 0n || isSameAsset(asset, USDC)) {
        return amount;
      }
      const sale = await fetchBestSale(
        network,
        asset,
        stroopsToDecimal(amount / parts),
        USDC,
        signal,
      );
      const isOwnBuyer =
        asset.issuer !== undefined && sale?.paidWithTokenOf === holder;
      return sale === null || isOwnBuyer
        ? null
        : (decimalToStroops(sale.amount) ?? 0n) * parts;
    },
    staleTime: FRESH,
  });
}

/** What the round trip spends, in USDC. */
export const ROUND_TRIP = "100";

/**
 * What is left of 100 USDC that buy an asset and sell it again at once. Null
 * when one of the two is not possible.
 */
export function roundTripQuery(network: NetworkId, asset: AssetRef) {
  return queryOptions({
    queryKey: [network, "horizon", "round-trip", keyOf(asset)],
    queryFn: async ({ signal }) => {
      const bought = await fetchBestSale(
        network,
        USDC,
        ROUND_TRIP,
        asset,
        signal,
      );
      if (bought === null) {
        return null;
      }
      const sold = await fetchBestSale(
        network,
        asset,
        bought.amount,
        USDC,
        signal,
      );
      return sold && sold.amount;
    },
    staleTime: FRESH,
  });
}

export function sameCodeQuery(network: NetworkId, code: string) {
  return queryOptions({
    queryKey: [network, "horizon", "same-code", code],
    queryFn: ({ signal }) => fetchSameCode(network, code, signal),
    staleTime: 60 * FRESH, // hundreds of records for a known code
  });
}

/** The tokens an account made, most held first. */
export function issuedAssetsQuery(network: NetworkId, issuer: string) {
  return queryOptions({
    queryKey: [network, "horizon", "issued", issuer],
    queryFn: async ({ signal }) =>
      mostHeldFirst(
        await fetchAssetStats(network, { asset_issuer: issuer }, signal),
      ),
    staleTime: FRESH,
  });
}
