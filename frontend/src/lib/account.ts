import { decimalToStroops } from "@/lib/format";
import type {
  AccountRecord,
  BalanceRecord,
  SignerRecord,
} from "@/lib/horizon/client";

// the network's base reserve, unchanged since launch and movable only by a
// validator vote on a protocol upgrade. Reading it per account would cost a
// request on every page for a number that is the same on all of them
const BASE_RESERVE_STROOPS = 5_000_000n;

// every account pays for its own entry plus one more, before any subentry
const BASE_ENTRIES = 2n;

/**
 * How an account's XLM splits between what it must keep and what it can
 * move, in stroops.
 */
export interface XlmBreakdown {
  total: bigint;
  reserved: bigint;
  liabilities: bigint;
  spendable: bigint;
}

function stroopsOf(value: string | undefined): bigint {
  return value === undefined ? 0n : (decimalToStroops(value) ?? 0n);
}

function nativeBalance(account: AccountRecord): BalanceRecord | undefined {
  return account.balances.find((balance) => balance.asset_type === "native");
}

/**
 * Splits the XLM balance into the part the ledger locks and the part the
 * account can actually spend. An account pays a reserve for itself and for
 * every subentry it owns: trustlines, offers, signers, and data entries.
 * Sponsored entries are paid for by someone else, and entries this account
 * sponsors for others are paid for here.
 */
export function xlmBreakdown(account: AccountRecord): XlmBreakdown | undefined {
  const native = nativeBalance(account);
  if (native === undefined) {
    return undefined;
  }
  const total = stroopsOf(native.balance);
  const sponsoring = BigInt(account.num_sponsoring ?? 0);
  const sponsored = BigInt(account.num_sponsored ?? 0);
  const entries =
    BASE_ENTRIES + BigInt(account.subentry_count) + sponsoring - sponsored;
  // a heavily sponsored account can owe fewer entries than the base two,
  // and the ledger never asks for a negative reserve
  const reserved = entries > 0n ? entries * BASE_RESERVE_STROOPS : 0n;
  const liabilities = stroopsOf(native.selling_liabilities);
  const spendable = total - reserved - liabilities;
  return {
    total,
    reserved,
    liabilities,
    spendable: spendable > 0n ? spendable : 0n,
  };
}

/** How a balance ranks in a list, before its name decides. */
function rankOf({ asset_type, balance }: BalanceRecord): number {
  if (asset_type === "native") {
    return 0;
  }
  if (stroopsOf(balance) === 0n) {
    return 3;
  }
  return asset_type === "liquidity_pool_shares" ? 2 : 1;
}

/**
 * Balances in reading order: XLM first because it is the one every account
 * has, then what else it holds by asset code, pool shares, and the trustlines
 * with nothing on them.
 */
export function sortedBalances(account: AccountRecord): BalanceRecord[] {
  return account.balances.toSorted(
    (left, right) =>
      rankOf(left) - rankOf(right) ||
      (left.asset_code ?? "").localeCompare(right.asset_code ?? ""),
  );
}

/** Who has to sign for a payment. */
export type PaymentRule =
  /** any of its signers will do, as long as they are this many */
  | { kind: "count"; needed: number }
  /** some signers count for more, so it takes this much weight */
  | { kind: "weight"; needed: number }
  /** not even all of them together are enough */
  | { kind: "nobody" };

/** How many it takes when they sign in this order. */
function signaturesFor(needed: number, signers: SignerRecord[]) {
  let weight = 0;
  const last = signers.findIndex((signer) => {
    weight += signer.weight;
    return weight >= needed;
  });
  return last === -1 ? undefined : last + 1;
}

export function paymentRule({
  signers,
  thresholds,
}: AccountRecord): PaymentRule {
  const needed = Math.max(1, thresholds.med_threshold);
  const lightestFirst = signers
    .filter(({ weight }) => weight > 0)
    .toSorted((left, right) => left.weight - right.weight);
  const most = signaturesFor(needed, lightestFirst);
  if (most === undefined) {
    return { kind: "nobody" };
  }
  return most === signaturesFor(needed, lightestFirst.toReversed())
    ? { kind: "count", needed: most }
    : { kind: "weight", needed };
}

/** Which signers it takes, where all of them count the same. */
export function signersNeeded(
  needed: number,
  signers: number,
  whose: "its" | "these",
): string {
  if (needed === signers) {
    return `${signers === 2 ? "both" : `all ${signers}`} of ${whose} signers`;
  }
  return `${needed === 1 ? "one" : `any ${needed}`} of ${whose} ${signers} signers`;
}

function totalWeight({ signers }: AccountRecord): number {
  return signers.reduce((sum, { weight }) => sum + weight, 0);
}

/**
 * Whether nobody can ever pay from an account again. Whoever has the weight
 * to change its rules could give himself the weight for a payment.
 */
export function isLocked(account: AccountRecord): boolean {
  const { med_threshold: pay, high_threshold: change } = account.thresholds;
  return totalWeight(account) < Math.max(1, Math.min(pay, change));
}

/** Whether nobody can change who signs for an account, or close it. */
export function isFixed(account: AccountRecord): boolean {
  return totalWeight(account) < Math.max(1, account.thresholds.high_threshold);
}

/** What it takes to act in the name of an account, in a few words. */
export function whoSigns(account: AccountRecord): string {
  if (isLocked(account)) {
    return "nobody can sign for it any more";
  }
  const rule = paymentRule(account);
  const signers = account.signers.filter(({ weight }) => weight > 0).length;
  if (rule.kind === "nobody") {
    return "nobody can sign for it now, but its signers can change that";
  }
  if (rule.kind === "weight") {
    return `its ${signers} signers need a weight of ${rule.needed}`;
  }
  if (signers === 1) {
    return "one key is enough to sign for it";
  }
  const who = signersNeeded(rule.needed, signers, "its");
  return rule.needed === 1 ? `${who} is enough` : `${who} have to sign`;
}

/** What an issuer can do to everyone who holds its tokens. */
export function issuerPowers(flags: Partial<AccountRecord["flags"]>): string[] {
  return [
    flags.auth_required && "choose its holders",
    flags.auth_revocable && "freeze balances",
    flags.auth_clawback_enabled && "take tokens back",
  ].filter((power) => typeof power === "string");
}
