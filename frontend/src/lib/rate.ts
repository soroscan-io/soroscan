import { formatAmount } from "@/lib/format";

/** An exact price: what one unit of an asset is worth in another. */
export interface Rate {
  n: bigint;
  d: bigint;
}

const POSITIVE = /^[1-9]\d*$/;
const MAX_DECIMALS = 14; // two amounts of 7 decimals divided by each other

/** Reads a ratio as Horizon sends it; undefined when it is not one. */
export function parseRate(price?: {
  n?: string | number;
  d?: string | number;
}): Rate | undefined {
  const [n, d] = [String(price?.n), String(price?.d)];
  return POSITIVE.test(n) && POSITIVE.test(d)
    ? { n: BigInt(n), d: BigInt(d) }
    : undefined;
}

export function inverseOf({ n, d }: Rate): Rate {
  return { n: d, d: n };
}

/** The price of a first asset in a third one, through the one in between. */
export function through(first: Rate, second: Rate): Rate {
  return { n: first.n * second.n, d: first.d * second.d };
}

export function convert(stroops: bigint, { n, d }: Rate): bigint {
  return (stroops * n) / d;
}

/** Rounded, with enough digits left to tell very small prices apart. */
export function formatRate({ n, d }: Rate, digits = 4): string {
  const least = 10n ** BigInt(digits - 1) * d;
  let decimals = 0;
  let scaled = n;
  while (scaled < least && decimals < MAX_DECIMALS) {
    scaled *= 10n;
    decimals += 1;
  }
  return formatAmount(String((scaled + d / 2n) / d), decimals);
}

/** How far a price moved, in hundredths of a percent. */
export function changeBetween(from: Rate, to: Rate): bigint {
  return ((to.n * from.d - from.n * to.d) * 10_000n) / (from.n * to.d);
}

export function formatChange(hundredths: bigint): string {
  const sign = hundredths > 0n ? "+" : "";
  return `${sign}${formatAmount(String(hundredths), 2)}%`;
}
