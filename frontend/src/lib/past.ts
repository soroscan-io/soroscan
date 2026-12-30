import { StrKey } from "@stellar/stellar-sdk/base";
import {
  assetCodeOf,
  presentRoute,
  presentType,
  type PrimaryOp,
} from "@/lib/activity";
import { settle, type Movement } from "@/lib/balance-changes";
import { stroopsToDecimal } from "@/lib/format";
import type { AssetRef } from "@/lib/horizon/client";
import type { PastAmount, PastTransaction } from "@/lib/indexer/client";
import { XLM } from "@/lib/market";

/** The operations that the index calls by another name than Horizon. */
const TYPES: Record<string, string> = {
  path_payment: "path_payment_strict_send",
  pool_deposit: "liquidity_pool_deposit",
  pool_withdraw: "liquidity_pool_withdraw",
  contract_call: "invoke_host_function",
  upload_code: "upload_contract_code",
  extend: "extend_footprint_ttl",
  restore: "restore_footprint",
  revoke: "revoke_sponsorship",
};

// some kinds are two operations, which differ in what else they name
function typeOf({ kind, other, sent }: PastTransaction): string {
  switch (kind) {
    case "offer":
      return sent === undefined ? "change_offers" : "trade";
    case "clawback":
      return other === undefined ? "clawback_claimable_balance" : "clawback";
    case "sponsoring":
      return other === undefined
        ? "end_sponsoring_future_reserves"
        : "begin_sponsoring_future_reserves";
    default:
      return TYPES[kind] ?? kind;
  }
}

/**
 * The asset that a token of the index is. Undefined for one that a contract
 * keeps, and for names that no asset can have, which failed transactions use.
 */
export function assetOf(token: string): AssetRef | undefined {
  if (token === XLM.code) {
    return XLM;
  }
  const end = Math.max(token.lastIndexOf("-"), 0);
  const code = assetCodeOf(undefined, token.slice(0, end));
  const issuer = token.slice(end + 1);
  return code !== undefined && StrKey.isValidEd25519PublicKey(issuer)
    ? { code, issuer }
    : undefined;
}

/** Whether a token of the index is one that a contract keeps. */
export function isContractToken(token: string): boolean {
  return StrKey.isValidContract(token);
}

function decimalOf(side: PastAmount | undefined): string | undefined {
  return side?.amount === undefined
    ? undefined
    : stroopsToDecimal(BigInt(side.amount));
}

/** What a transaction did, in the terms in which its records would say it. */
export function presentPast(past: PastTransaction): PrimaryOp {
  const { source, other, sent, received } = past;
  const type = typeOf(past);
  // a trade names what came in last, and everything else has one side only
  const [main, spent] = received ? [received, sent] : [sent, undefined];
  const asset = main && assetOf(main.token);
  const spentAsset = spent && assetOf(spent.token);
  const op: PrimaryOp = {
    ...presentType(type),
    ...(past.succeeded ? {} : { failed: true }),
    from: source,
    to: other,
    detail: past.functionName,
    amount: decimalOf(main),
    assetCode: asset?.code,
    assetIssuer: asset?.issuer,
    sourceAmount: decimalOf(spent),
    sourceAssetCode: spentAsset?.code,
    sourceAssetIssuer: spentAsset?.issuer,
  };
  switch (type) {
    case "path_payment_strict_send":
      return presentRoute(op);
    case "clawback":
      return { ...op, from: other, to: source }; // told by who lost it
    case "change_trust":
      return { ...op, amount: undefined, limit: op.amount };
    // the index names the first who can claim it, often the one who sent it
    case "create_claimable_balance":
      return { ...op, to: undefined };
    default:
      return op;
  }
}

/**
 * Whether an account can have gained or lost more in a transaction than its
 * row tells, which is about one operation and those that it names.
 */
function isOpen(past: PastTransaction, account: string): boolean {
  const { operations, kind, source, other, sent, received } = past;
  const isSource = source === account;
  if (operations > 1) {
    return true;
  }
  switch (kind) {
    // offers of others can have filled both of these
    case "path_payment":
      return !isSource && other !== account;
    case "offer":
      return !isSource && sent !== undefined;
    // the sides are those of the account that sent the call, or else those of
    // whoever signed it, and the row does not say which of the two
    case "contract_call":
      return !isSource || sent !== undefined || received !== undefined;
    default:
      return false;
  }
}

/** A side of a transaction, who it belongs to, and which way it went. */
type Flow = [
  holder: string | undefined,
  side: PastAmount | undefined,
  sign: 1n | -1n,
];

/** All that moved, or undefined for a kind that does not tell. */
function flowsOf(past: PastTransaction): Flow[] | undefined {
  const { kind, source, other, sent, received } = past;
  switch (kind) {
    case "create_account":
    case "payment":
    case "account_merge":
      return [
        [source, sent, -1n],
        [other, sent, 1n],
      ];
    case "path_payment":
      return [
        [source, sent, -1n],
        [other, received, 1n],
      ];
    case "clawback":
      return [[other, received, -1n]];
    case "pool_deposit":
      return [
        [source, sent, -1n],
        [source, received, -1n],
      ];
    case "pool_withdraw":
      return [
        [source, sent, 1n],
        [source, received, 1n],
      ];
    case "offer":
    case "create_claimable_balance":
    case "claim_claimable_balance":
      return [
        [source, sent, -1n],
        [source, received, 1n],
      ];
    case "contract_call":
    case "change_trust":
    case "allow_trust":
    case "set_trust_line_flags":
    case "set_options":
    case "manage_data":
    case "bump_sequence":
    case "sponsoring":
    case "revoke":
    case "upload_code":
    case "extend":
    case "restore":
      return [];
    default:
      return undefined;
  }
}

/**
 * What a transaction brought the account or took from it, or undefined where
 * its row leaves that open. Fees are left out.
 */
export function pastMovements(
  past: PastTransaction,
  account: string,
): Movement[] | undefined {
  if (!past.succeeded) {
    return [];
  }
  const flows = isOpen(past, account) ? undefined : flowsOf(past);
  if (flows === undefined) {
    return undefined;
  }
  const movements: Movement[] = [];
  for (const [holder, side, sign] of flows) {
    if (holder !== account || side === undefined) {
      continue;
    }
    const asset = assetOf(side.token);
    if (asset === undefined || side.amount === undefined) {
      return undefined;
    }
    movements.push({
      holder,
      assetCode: asset.code,
      assetIssuer: asset.issuer,
      stroops: sign * BigInt(side.amount),
    });
  }
  return settle(movements);
}
