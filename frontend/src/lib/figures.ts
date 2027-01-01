import type { Spot } from "@/lib/curve";
import { formatAmount, formatTokenDisplay } from "@/lib/format";
import type {
  Figures,
  FiguresDays,
  Market,
  Vault,
} from "@/lib/indexer/figures";
import type { KnownName } from "@/lib/labels";
import { formatChange } from "@/lib/rate";

export const PERIODS: { value: `${FiguresDays}`; label: string }[] = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
  { value: "365", label: "1y" },
];

const BILLION = 1_000_000_000n;
const MOST = BILLION * BILLION; // nobody can picture more, and it has to fit
const CENTS = 2;
const IN_WORDS = new Intl.NumberFormat("en-US", {
  notation: "compact",
  compactDisplay: "long",
  maximumFractionDigits: 1,
});

/**
 * An amount as exact as a reader needs it: cents from one on, words for what
 * is too long to read, and the first digits of what is smaller than one.
 */
export function formatKept(amount: bigint, decimals: number): string {
  const one = 10n ** BigInt(decimals);
  if (amount > MOST * one) {
    return `over ${IN_WORDS.format(MOST)}`;
  }
  if (amount >= BILLION * one) {
    return IN_WORDS.format(amount / one);
  }
  if (amount < one) {
    return formatTokenDisplay(String(amount), decimals);
  }
  const step = 10n ** BigInt(Math.max(0, decimals - CENTS));
  return formatAmount(String((amount / step) * step), decimals);
}

const MILLION_UNITS = 1_000_000n;
const THOUSAND_UNITS = 1000n;
const IN_SHORT = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 4,
});

/**
 * An amount beside what it is worth, which says already how much it is: in
 * four digits from a million on, and without a fraction from a thousand on.
 */
export function formatShort(amount: bigint, decimals: number): string {
  const one = 10n ** BigInt(decimals);
  if (amount < THOUSAND_UNITS * one || amount >= BILLION * one) {
    return formatKept(amount, decimals);
  }
  return amount >= MILLION_UNITS * one
    ? IN_SHORT.format(amount / one)
    : formatAmount(String(amount / one), 0);
}

/** How much one amount is of another, in words that never say all too early. */
export function shareText(part: bigint, whole: bigint): string {
  if (part === 0n || whole === 0n) {
    return "0%";
  }
  const percent = (part * 100n + whole / 2n) / whole;
  if (percent === 0n) {
    return "<1%";
  }
  return percent === 100n && part < whole ? ">99%" : `${percent}%`;
}

/** Every token that some figures are about, each once. */
export function tokensIn(figures: Figures[]): string[] {
  const tokens = figures.flatMap((entry) => {
    switch (entry.kind) {
      case "lending":
        return entry.reserves.map(({ asset }) => asset);
      case "pool":
        return entry.tokens.map(({ asset }) => asset);
      default:
        return entry.asset === undefined ? [] : [entry.asset];
    }
  });
  return [...new Set(tokens)].sort();
}

/** Whether nobody has anything in it, which a rest too small to share is not. */
export function isEmpty(figures: Figures): boolean {
  switch (figures.kind) {
    case "vault":
      return figures.shares === 0n;
    case "lending":
      return figures.reserves.every(({ supplied }) => supplied === 0n);
    case "pool":
      return figures.tokens.every(({ amount }) => amount === 0n);
    case "market":
      return figures.long + figures.short === 0n;
  }
}

/** Whether a vault put something into a place that only speaks for itself. */
export function hasUnknownPlace(figures: Figures): boolean {
  return (
    figures.kind === "vault" &&
    figures.parts.some(({ isKnown, amount }) => !isKnown && amount > 0n)
  );
}

/** Those of one kind among some figures. */
export function ofKind<Kind extends Figures["kind"]>(
  all: Figures[],
  kind: Kind,
): Extract<Figures, { kind: Kind }>[] {
  return all.filter(
    (one): one is Extract<Figures, { kind: Kind }> => one.kind === kind,
  );
}

/** The vault that a project is about: its only one, with no pools beside it. */
export function mainVault(all: Figures[]): Figures<Vault> | undefined {
  const used = all.filter((figures) => !isEmpty(figures));
  const vaults = used.filter((figures) => figures.kind === "vault");
  const isMain = used.every(
    ({ kind }) => kind === "vault" || kind === "market",
  );
  return isMain && vaults.length === 1 ? vaults[0] : undefined;
}

/** Whether traders win from a vault what it loses: both have to name the other. */
export function areOpposite(
  vault?: Figures,
  market?: Figures,
): market is Figures<Market> {
  return (
    vault?.kind === "vault" &&
    market?.kind === "market" &&
    vault.strategy === market.contract &&
    market.vault === vault.contract
  );
}

/** The readings of a vault that can be compared with its newest one. */
export function readingsOf(
  latest: Figures<Vault>,
  past: Figures[],
): Figures<Vault>[] {
  const newest = Date.parse(latest.takenAt);
  return [
    ...past
      .filter((figures) => figures.kind === "vault")
      .filter(
        ({ asset, takenAt }) =>
          asset === latest.asset && Date.parse(takenAt) < newest,
      ),
    latest,
  ];
}

// one unit less is then no more than a hundredth of a percent
const LEAST_TO_COMPARE = 10_000n;

const canCompare = ({ total, shares }: Vault) =>
  total >= LEAST_TO_COMPARE && shares >= LEAST_TO_COMPARE;

/** How far the value of one share had moved at a moment, in millionths. */
export interface Result {
  takenAt: string;
  change: bigint;
}

const MILLION = 1_000_000n;

/**
 * What became of a deposit since the first of these readings. It begins anew
 * after the vault was empty, because no deposit lasted through that.
 */
function resultsOf(
  readings: Figures<Vault>[],
  worthOf: (vault: Vault) => bigint,
): Result[] {
  const start = readings.findLastIndex((reading) => !canCompare(reading)) + 1;
  const lasting = readings.slice(start);
  const from = lasting.findIndex((one) => worthOf(one) >= LEAST_TO_COMPARE);
  if (from === -1) {
    return [];
  }
  const first = lasting[from];
  const before = worthOf(first);
  return lasting.slice(from).map((reading) => ({
    takenAt: reading.takenAt,
    change:
      (worthOf(reading) * first.shares * MILLION) / (reading.shares * before) -
      MILLION,
  }));
}

/** What depositors would get for all shares, which is never less than nothing. */
function paidOut({ total, owedToTraders = 0n }: Vault): bigint {
  return total > owedToTraders ? total - owedToTraders : 0n;
}

export interface Outcome {
  results: Result[];
  /** whether it leaves out what traders have won and not been paid yet */
  isBeforeTrades: boolean;
}

/**
 * What became of a deposit, after what is owed to traders where at least two
 * readings tell that.
 */
export function outcomeOf(
  readings: Figures<Vault>[],
  strategy?: Figures,
): Outcome {
  const settled = readings.filter(
    ({ owedToTraders }) => owedToTraders !== undefined,
  );
  const results = resultsOf(settled, paidOut);
  return results.length > 1
    ? { results, isBeforeTrades: false }
    : {
        results: resultsOf(readings, ({ total }) => total),
        isBeforeTrades:
          settled.length > 0 || areOpposite(readings.at(-1), strategy),
      };
}

const HUNDREDTH = MILLION / 10_000n; // of a percent

/** A result in percent, with its sign. */
export function resultText(change: bigint): string {
  const size = change < 0n ? -change : change;
  if (change !== 0n && size < HUNDREDTH) {
    return "less than 0.01%";
  }
  const rounded = (size + HUNDREDTH / 2n) / HUNDREDTH;
  return formatChange(change < 0n ? -rounded : rounded);
}

/** Where moments stand between the first and the last of them. */
function acrossOf(moments: string[]): number[] {
  const times = moments.map(Date.parse);
  const [start, end] = [times[0], times[times.length - 1]];
  return times.map((at) => (end === start ? 1 : (at - start) / (end - start)));
}

const FINE = 10_000n;

/** A share for the drawing alone, never an amount to read. */
const drawn = (part: bigint, whole: bigint) =>
  Number((part * FINE) / whole) / Number(FINE);

const LEAST_SPREAD = 2_000n; // a fifth of a percent, or a mere hair looks wild

const NEAR = 0.2; // words closer than this would touch

/**
 * Results over time, where on the drawing nothing is won or lost, and what its
 * top and its bottom stand for.
 */
export function resultSpots(results: Result[]): {
  spots: Spot[];
  zero: number;
  ends: { y: number; change: bigint }[];
} {
  const changes = results.map(({ change }) => change);
  const low = changes.reduce((least, one) => (one < least ? one : least), 0n);
  const high = changes.reduce((most, one) => (one > most ? one : most), 0n);
  const spread = high - low > LEAST_SPREAD ? high - low : LEAST_SPREAD;
  const top = high + (spread - (high - low)) / 2n;
  const across = acrossOf(results.map(({ takenAt }) => takenAt));
  const zero = drawn(top, spread);
  return {
    spots: changes.map((change, index) => ({
      x: across[index],
      y: drawn(top - change, spread),
    })),
    zero,
    ends: [
      { y: 0, change: top },
      { y: 1, change: top - spread },
    ].filter(({ y }) => Math.abs(y - zero) > NEAR),
  };
}

const LEAST_HOURLY = 10_000_000_000n; // in ten-millionths of a dollar

/**
 * Those that the index reads every hour. It reads the others once a day, which
 * are not on the list and keep little.
 */
export function readHourly(
  figures: Figures[],
  worths: ReadonlyMap<string, bigint> = new Map(),
): Figures[] {
  return figures.filter(
    ({ contract, of }) =>
      of === undefined || (worths.get(contract) ?? 0n) >= LEAST_HOURLY,
  );
}

const LATE_MS = 3 * 60 * 60_000; // three rounds that missed it

/** Whether a reading is so old that much can have happened since. */
export function isOld({ takenAt }: Figures, now: number): boolean {
  return now - Date.parse(takenAt) > LATE_MS;
}

/** Whether the public list says that a contract keeps something for others. */
export function keepsForOthers(known?: KnownName): boolean {
  return (
    known?.tags?.some((tag) => ["vault", "pool", "market"].includes(tag)) ??
    false
  );
}
