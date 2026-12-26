import type { KnownName } from "@/lib/directory";
import type { Side } from "@/lib/flow/parties";
import type { TrailEnd } from "@/lib/flow/trail";
import { formatAmount } from "@/lib/format";

const ONE = 10_000_000n;

/**
 * An amount short enough to compare at a glance: whole units from a thousand
 * on, cents below that, and every digit of what is smaller than one.
 */
export function formatGlance(stroops: bigint): string {
  if (stroops < ONE) {
    return formatAmount(String(stroops));
  }
  const step = stroops < 1000n * ONE ? ONE / 100n : ONE;
  return formatAmount(String((stroops / step) * step));
}

export function formatShare(share: number): string {
  const percent = Math.round(share * 100);
  return percent === 0 ? "<1%" : `${percent}%`;
}

export function codeOf(asset: string): string {
  return asset.split("-")[0];
}

export function count(amount: number, noun: string): string {
  return `${amount.toLocaleString("en-US")} ${noun}${amount === 1 ? "" : "s"}`;
}

/** What stands above a column, by its signed distance to the start. */
export function columnTitle(column: number): string {
  if (column === 0) {
    return "This account";
  }
  if (Math.abs(column) === 1) {
    return column > 0 ? "Went to" : "Came from";
  }
  return column > 0 ? "Then went to" : "Before that, from";
}

const TAG_LABELS: Record<string, string> = {
  exchange: "Exchange",
  custodian: "Custodian",
  anchor: "Anchor",
  issuer: "Issuer",
};

/** What kind of account this is, in one word, when that is known. */
export function kindOf(address: string, name?: KnownName): string | undefined {
  const tag = name?.tags.find((candidate) => candidate in TAG_LABELS);
  if (tag !== undefined) {
    return TAG_LABELS[tag];
  }
  return address.startsWith("C") ? "Contract" : undefined;
}

export function isReported(name?: KnownName): boolean {
  return (
    name?.tags.some((tag) => tag === "malicious" || tag === "unsafe") ?? false
  );
}

/** Why the trail ends at an account, for a reader who never heard the terms. */
export function endText(end: TrailEnd, side: Side, asset: string): string {
  switch (end) {
    case "loop":
      return "The money came back to an account this trail already passed.";
    case "issuer":
      return side === "out"
        ? `This account issues ${codeOf(asset)}. What is sent back to it no longer exists.`
        : `This account issues ${codeOf(asset)}, so the money was created here.`;
    case "contract":
      return "This is a contract. Its code decides what happens to the money.";
    case "exchange":
      return "Money of many customers is kept together here, so the trail ends.";
  }
}

export function emptyText(side: Side, asset: string, isStart: boolean) {
  const code = codeOf(asset);
  if (isStart) {
    return side === "out"
      ? `No ${code} left this account in the payments read so far.`
      : `No ${code} reached this account in the payments read so far.`;
  }
  return side === "out"
    ? `No ${code} has left this account since the money arrived.`
    : `No ${code} reached this account before that.`;
}

/** How long something took, to the nearest whole minute or hour. */
export function formatSpan(milliseconds: number): string {
  const minutes = Math.max(1, Math.round(milliseconds / 60_000));
  return minutes < 60
    ? count(minutes, "minute")
    : count(Math.round(minutes / 60), "hour");
}

/** A moment to the minute, in the reader's own time. */
export function formatMinute(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(Date.parse(iso));
}
