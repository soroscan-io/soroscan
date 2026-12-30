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

const MILLION = 1_000_000n * ONE;
const IN_WORDS = new Intl.NumberFormat("en-US", {
  notation: "compact",
  compactDisplay: "long",
  maximumFractionDigits: 1,
});

/** A large amount in words, like 286.5 million; the exact one goes beside it. */
export function formatLarge(stroops: bigint): string {
  return stroops < MILLION
    ? formatGlance(stroops)
    : IN_WORDS.format(stroops / ONE);
}

const CENT = ONE / 100n;

/** What something is worth, which is never as exact as an amount. */
export function formatWorth(stroops: bigint): string {
  return stroops < CENT
    ? "less than 0.01 USDC"
    : `about ${formatGlance((stroops / CENT) * CENT)} USDC`;
}

export function formatShare(share: number): string {
  const percent = Math.round(share * 100);
  if (percent === 0) {
    return "<1%";
  }
  return percent === 100 && share < 1 ? ">99%" : `${percent}%`;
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
    : `No earlier ${code} payment to this account was found.`;
}

/** A length of time, to the nearest whole minute, hour, day or year. */
export function formatSpan(milliseconds: number): string {
  const minutes = Math.max(1, Math.round(milliseconds / 60_000));
  if (minutes < 60) {
    return count(minutes, "minute");
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return count(hours, "hour");
  }
  const days = Math.round(hours / 24);
  return days < 730
    ? count(days, "day")
    : count(Math.round(days / 365.25), "year");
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
