import { StrKey } from "@stellar/stellar-sdk/base";
import { assetContract } from "@/lib/asset-contract";
import { formatAmount } from "@/lib/format";
import type { NetworkId } from "@/lib/network";
import type { ScDisplay } from "@/lib/scval";
import type { TraceEvent } from "@/lib/tx-trace";

/** A balance that moved, read out of the event that moved it. */
export interface TokenMove {
  from?: string;
  to?: string;
  /** decimal string; the raw stroops never pass through a JS number */
  amount: string;
  code: string;
  /** XLM has none */
  issuer?: string;
}

// the SEP-41 token interface
const MOVE_EVENTS = new Set(["transfer", "mint", "burn", "clawback"]);

const AMOUNT_TYPES = new Set(["i128", "u128", "i64", "u64", "i32", "u32"]);

function addressOf(value: ScDisplay | undefined): string | undefined {
  return value?.kind === "address" ? value.address : undefined;
}

// "native", or "CODE:ISSUER" for everything else
function assetOf(
  value: ScDisplay | undefined,
): Pick<TokenMove, "code" | "issuer"> | undefined {
  if (value?.kind !== "text") {
    return undefined;
  }
  if (value.text === "native") {
    return { code: "XLM" };
  }
  const [code, issuer] = value.text.split(":");
  return /^[a-zA-Z0-9]{1,12}$/.test(code) &&
    StrKey.isValidEd25519PublicKey(issuer)
    ? { code, issuer }
    : undefined;
}

// a transfer to a muxed address wraps its amount in a map with the muxed id
function amountOf(data: ScDisplay | undefined): string | undefined {
  const value =
    data?.kind === "map"
      ? data.entries.find(
          ({ key }) => key.kind === "text" && key.text === "amount",
        )?.value
      : data;
  return value?.kind === "text" && AMOUNT_TYPES.has(value.type)
    ? value.text
    : undefined;
}

/**
 * What a token event did to somebody's balance. A contract event carries the
 * amount as raw stroops among its arguments, which says little on its own;
 * this reads it as the movement it stands for, so a trace can show the money
 * where it moved rather than only where it was announced.
 *
 * Only the contract of the asset itself is believed. Any other can write the
 * name of a well-known token, and count in units of its own, so its events
 * move nothing this can vouch for.
 */
export function tokenMove(
  network: NetworkId,
  event: TraceEvent,
): TokenMove | undefined {
  const name = event.topics[0];
  if (name?.kind !== "text" || !MOVE_EVENTS.has(name.text)) {
    return undefined;
  }
  const amount = amountOf(event.data);
  if (amount === undefined) {
    return undefined;
  }
  const parties = event.topics.slice(1);
  const asset = assetOf(parties.at(-1));
  if (
    asset === undefined ||
    event.contract !== assetContract(network, asset.code, asset.issuer)
  ) {
    return undefined;
  }
  const [first, second] = parties.map(addressOf);
  // before protocol 23 mint and clawback named the admin ahead of the holder
  const holder = second ?? first;
  const from =
    name.text === "mint"
      ? undefined
      : name.text === "clawback"
        ? holder
        : first;
  const to =
    name.text === "mint"
      ? holder
      : name.text === "transfer"
        ? second
        : undefined;
  if (from === undefined && to === undefined) {
    return undefined;
  }
  return {
    from,
    to,
    amount: formatAmount(amount),
    ...asset,
  };
}
