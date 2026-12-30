// Bidi controls (U+202A-202E, U+2066-2069), LRM/RLM (U+200E-200F), and
// C0/C1 controls minus tab/newline: all of these can reorder or hide
// neighboring text in an attacker-chosen way
const HOSTILE_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

const REPLACEMENT_CHAR = "\uFFFD";

export function sanitizeChainText(value: string): string {
  return value.replace(HOSTILE_CHARS, REPLACEMENT_CHAR);
}

/** Where a part of a text begins and ends. */
export type Span = [number, number];

export function truncateMiddle(value: string, visible = 4): string {
  if (value.length <= visible * 2 + 3) {
    return value;
  }
  return `${value.slice(0, visible)}...${value.slice(-visible)}`;
}

/** Cuts a fraction short, but never so far that something looks like nothing. */
function shorten(amount: string, maxFraction: number): string {
  const [whole, fraction = ""] = amount.split(".");
  const first = fraction.search(/[1-9]/);
  const isTiny = whole === "0" && first >= maxFraction;
  const shown = fraction
    .slice(0, isTiny ? first + 2 : maxFraction)
    .replace(/0+$/, "");
  return shown === "" ? whole : `${whole}.${shown}`;
}

/** Display-only trim to 5 fraction digits; full precision stays on detail pages. */
export function formatXlmDisplay(stroops: string): string {
  return formatTokenDisplay(stroops, 7);
}

/** The same for a token that has more or fewer decimals than XLM. */
export function formatTokenDisplay(amount: string, decimals: number): string {
  return shorten(formatAmount(amount, decimals), 5);
}

/**
 * Absolute chain timestamp in the reader's own timezone, with the zone
 * spelled out so the moment is never ambiguous. Intl renders it, so the
 * month name and separators follow the locale rather than hardcoded text.
 */
export function formatTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return "-";
  }
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(parsed);
}

const DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});
const HOUR = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export const formatDate = (at: number) => DATE.format(at);
export const formatHour = (at: number) => HOUR.format(at);

const DAY = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
});

/** A day of any year, in the reader's own time. */
export const formatDay = (at: number) => DAY.format(at);

const MONTH = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
});

/** For what began long ago, where the day says little. */
export const formatMonth = (at: number) => MONTH.format(at);

/** A moment within the last year, in the reader's own time. */
export function formatMoment(at: number): string {
  return `${formatDate(at)}, ${formatHour(at)}`;
}

export function formatAgo(iso: string, nowMs: number): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return "-";
  }
  const seconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ago`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h ago`;
  }
  const days = Math.floor(seconds / 86400);
  if (days < 60) {
    return `${days}d ago`;
  }
  const months = Math.floor(days / 30.44); // the average length of one
  return months < 24 ? `${months}mo ago` : `${Math.floor(days / 365.25)}y ago`;
}

/**
 * Display-only formatting for Horizon decimal amount strings ("12.5000000"):
 * grouped integer part, fraction trimmed to 5 digits. Never touches a JS
 * number; non-decimal input is returned unchanged.
 */
export function formatDecimalDisplay(value: string, maxFraction = 5): string {
  if (!/^\d+(\.\d+)?$/.test(value)) {
    return sanitizeChainText(value);
  }
  const [intPart, fraction = ""] = value.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return shorten(`${grouped}.${fraction}`, maxFraction);
}

/** The largest amount there is, which is how a trustline says "no limit". */
export const MAX_AMOUNT = "922337203685.4775807";

/**
 * A 7-decimal amount string as exact stroops. Anything that is not a
 * plain unsigned decimal of that precision returns undefined rather than
 * a silently rounded number.
 */
export function decimalToStroops(value: string): bigint | undefined {
  if (!/^\d+(\.\d{1,7})?$/.test(value)) {
    return undefined;
  }
  const [intPart, fraction = ""] = value.split(".");
  return BigInt(intPart + fraction.padEnd(7, "0"));
}

/** The plain decimal the network writes for an amount, without separators. */
export function stroopsToDecimal(stroops: bigint): string {
  return formatAmount(String(stroops)).replaceAll(",", "");
}

/**
 * Difference of two 7-decimal amount strings (fee pools, balances) as a
 * decimal string, exact via BigInt. Malformed input or a negative result
 * (a provider glitch, never a real chain state) returns undefined.
 */
export function subtractDecimalStrings(
  minuend: string,
  subtrahend: string,
): string | undefined {
  const left = decimalToStroops(minuend);
  const right = decimalToStroops(subtrahend);
  if (left === undefined || right === undefined) {
    return undefined;
  }
  const delta = left - right;
  if (delta < 0n) {
    return undefined;
  }
  const digits = delta.toString().padStart(8, "0");
  const intPart = digits.slice(0, -7);
  const fraction = digits.slice(-7).replace(/0+$/, "");
  return fraction === "" ? intPart : intPart + "." + fraction;
}

/**
 * Formats an integer amount string (stroops or token base units) without
 * ever passing it through a JS number, so i64/i128 precision is preserved.
 * Returns the input unchanged when it is not a plain integer string.
 */
export function formatAmount(raw: string, decimals = 7): string {
  if (!/^-?\d+$/.test(raw)) {
    return sanitizeChainText(raw); // the fallthrough must never carry hostile bytes
  }
  const negative = raw.startsWith("-");
  const digits = (negative ? raw.slice(1) : raw).padStart(decimals + 1, "0");
  const intPart = digits.slice(0, digits.length - decimals);
  const fraction =
    decimals > 0 ? digits.slice(-decimals).replace(/0+$/, "") : "";
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (negative ? "-" : "") + grouped + (fraction ? "." + fraction : "");
}
