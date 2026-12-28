import { StrKey } from "@stellar/stellar-sdk/base";
import {
  expectUnionVariant,
  type Asset,
  type ClaimAtom,
  type InflationPayout,
  type OperationResultTr,
} from "@stellar/stellar-sdk/xdr";
import { accountText, assetText } from "@/lib/archive/values";

/** What an operation bought from an offer or a pool, seen from their side. */
export interface Trade {
  /** missing for a pool */
  seller?: string;
  assetSold: Asset;
  amountSold: bigint;
  assetBought: Asset;
  amountBought: bigint;
}

function tradeOf(atom: ClaimAtom): Trade {
  switch (atom.type) {
    case "claimAtomTypeV0": {
      const { sellerEd25519 } = atom.v0;
      const seller = StrKey.encodeEd25519PublicKey(sellerEd25519.value);
      return { ...atom.v0, seller };
    }
    case "claimAtomTypeOrderBook":
      return {
        ...atom.orderBook,
        seller: accountText(atom.orderBook.sellerId),
      };
    case "claimAtomTypeLiquidityPool":
      return atom.liquidityPool;
  }
}

function routeOf(result: OperationResultTr) {
  if (result.type === "pathPaymentStrictSend") {
    return expectUnionVariant(
      result.pathPaymentStrictSendResult,
      "pathPaymentStrictSendSuccess",
    ).success;
  }
  return expectUnionVariant(
    expectUnionVariant(result, "pathPaymentStrictReceive")
      .pathPaymentStrictReceiveResult,
    "pathPaymentStrictReceiveSuccess",
  ).success;
}

/** What a path payment bought on its way. */
export function tradesOnRoute(result: OperationResultTr): Trade[] {
  return routeOf(result).offers.map(tradeOf);
}

export function amountReceived(result: OperationResultTr): bigint {
  return routeOf(result).last.amount;
}

/** What a path payment cost, which is what its first step took. */
export function amountSent(result: OperationResultTr): bigint {
  const trades = tradesOnRoute(result);
  if (trades.length === 0) {
    return amountReceived(result);
  }
  const names = trades.map(({ assetBought }) => assetText(assetBought));
  const next = names.findIndex((name) => name !== names[0]);
  return trades
    .slice(0, next === -1 ? undefined : next)
    .reduce((sum, { amountBought }) => sum + amountBought, 0n);
}

function offerResultOf(result: OperationResultTr) {
  if (result.type === "manageBuyOffer") {
    return expectUnionVariant(
      result.manageBuyOfferResult,
      "manageBuyOfferSuccess",
    );
  }
  return expectUnionVariant(
    // the network writes most passive offers down as sell offers
    result.type === "createPassiveSellOffer"
      ? result.createPassiveSellOfferResult
      : expectUnionVariant(result, "manageSellOffer").manageSellOfferResult,
    "manageSellOfferSuccess",
  );
}

/** What a new offer took at once from those that were there. */
export function tradesOfOffer(result: OperationResultTr): Trade[] {
  return offerResultOf(result).success.offersClaimed.map(tradeOf);
}

/** What an account still had when it was merged into another one. */
export function amountMerged(result: OperationResultTr): bigint {
  return expectUnionVariant(
    expectUnionVariant(result, "accountMerge").accountMergeResult,
    "accountMergeSuccess",
  ).sourceAccountBalance;
}

export function payoutsOf(result: OperationResultTr): InflationPayout[] {
  return expectUnionVariant(
    expectUnionVariant(result, "inflation").inflationResult,
    "inflationSuccess",
  ).payouts;
}
