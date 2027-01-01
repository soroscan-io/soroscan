import { formatDate, formatDay } from "@/lib/format";
import type { Direction } from "@/lib/growth";
import { isEmpty } from "@/lib/figures";
import type { Figures } from "@/lib/indexer/figures";
import { keyOf, type Value, type ValuePart } from "@/lib/indexer/value";
import type { Rate } from "@/lib/rate";

/** What lay in some contracts at a moment, with nothing counted twice. */
export interface Day {
  at: number;
  parts: ValuePart[];
  total: bigint;
}

interface ValueHistory {
  /** oldest first, without those of which too much is unknown, but with now */
  days: Day[];
  /** whether some of a day is taken from another one, or a day is left out */
  isPatched: boolean;
  /** whether some of it is said by two contracts, and counted once */
  isShared: boolean;
  /** contracts that were not read for so long that none of it counts */
  unread: string[];
}

const sum = (parts: { usd: bigint }[]) =>
  parts.reduce((total, { usd }) => total + usd, 0n);

/** What was read at one moment, for a quick answer about each part. */
interface Moment {
  parts: ReadonlyMap<string, ValuePart>;
  /** the contracts that said anything */
  read: ReadonlySet<string>;
  unpriced: ReadonlySet<string>;
}

function momentOf({ parts, unpriced, empty = [] }: Value): Moment {
  return {
    parts: new Map(parts.map((part) => [keyOf(part), part])),
    read: new Set([
      ...[...parts, ...unpriced].map(({ contract }) => contract),
      ...empty,
    ]),
    unpriced: new Set(
      unpriced
        .filter(({ isUnproven }) => !isUnproven)
        .map(({ contract, asset }) => `${contract} ${asset}`),
    ),
  };
}

/** What is known of one part on each day; missing where nobody knows it. */
function readingsOf(
  part: ValuePart,
  moments: Moment[],
): (ValuePart | undefined)[] {
  const { contract, asset } = part;
  const key = keyOf(part);
  const nothing = { ...part, amount: 0n, usd: 0n };
  return moments.map(({ parts, read, unpriced }) => {
    const isGone = read.has(contract) && !unpriced.has(`${contract} ${asset}`);
    return parts.get(key) ?? (isGone ? nothing : undefined);
  });
}

/** The tokens without a price; one of an unproven amount can have one. */
export function pricelessIn(unpriced: Value["unpriced"]): string[] {
  const tokens = unpriced.flatMap(({ asset, isUnproven }) =>
    asset === undefined || isUnproven ? [] : asset,
  );
  return [...new Set(tokens)];
}

/** What counts of each contract, with what it put into another one. */
export function worthsIn({ parts }: Value): ReadonlyMap<string, bigint> {
  const worths = new Map<string, bigint>();
  for (const { contract, usd } of parts) {
    worths.set(contract, (worths.get(contract) ?? 0n) + usd);
  }
  return worths;
}

/** What counts of a contract, missing where nothing of it is known to. */
export interface Counted {
  usd?: bigint;
  /** whether it claims more than what counts */
  isUnproven: boolean;
}

/** Tells of each contract what counts of it. */
export function countedIn(value?: Value): (contract: string) => Counted {
  const worths = value && worthsIn(value);
  const unproven = value && unprovenIn(value);
  return (contract) => {
    const usd = worths?.get(contract);
    const isUnproven = unproven?.has(contract) ?? false;
    return { usd: isUnproven ? usd || undefined : usd, isUnproven };
  };
}

/** The contracts that claim something which does not count without a proof. */
export function unprovenIn({ unpriced }: Value): ReadonlySet<string> {
  return new Set(
    unpriced.flatMap(({ contract, isUnproven }) =>
      isUnproven ? contract : [],
    ),
  );
}

const DAY_MS = 24 * 60 * 60_000;
const LONGEST_REST = 7 * DAY_MS;

/** Whether what was read at a moment can still stand for what is there now. */
export function isRecent(at: string, now: number): boolean {
  return now - Date.parse(at) <= LONGEST_REST;
}

/**
 * The contracts that keep something by a reading too old to count, also those
 * that were not read on any of the days that somebody looks at.
 */
export function unreadIn(
  figures: Figures[],
  { at }: Value,
  unread: string[],
): string[] {
  // a day is named by its last reading, which can be a day after this one
  const before = Date.parse(at) - DAY_MS;
  const old = figures.filter(
    (one) =>
      one.kind !== "market" && !isEmpty(one) && !isRecent(one.takenAt, before),
  );
  return [...new Set([...unread, ...old.map(({ contract }) => contract)])];
}

/** What stands in for a day without a reading, and whether that is a guess. */
function standIn(
  index: number,
  readings: (ValuePart | undefined)[],
  times: number[],
): { part: ValuePart; isGuess: boolean } {
  const before = readings.findLastIndex(
    (reading, at) => at < index && reading !== undefined,
  );
  const after = readings.findIndex(
    (reading, at) => at > index && reading !== undefined,
  );
  const isRecent =
    before !== -1 && times[index] - times[before] <= LONGEST_REST;
  return {
    part: readings[isRecent || after === -1 ? before : after]!,
    isGuess: !isRecent,
  };
}

const LEAST_UNKNOWN = 20n; // a twentieth can be missing without misleading

/**
 * What some contracts kept day by day. A contract that was not read on a day
 * did not lose what it keeps: its last reading stands in for a week. Where
 * there is none, the next one does as long as that is little, so that nothing
 * seems to grow only because it is read since then. Of other days nothing is
 * said. What has no reading of the last week is in none of the days, or it
 * would seem to leave on one of them.
 */
export function historyOf(values: Value[]): ValueHistory {
  // without a price now it is not in the total, so it is in none before either
  const priceless = new Set(pricelessIn(values.at(-1)?.unpriced ?? []));
  const moments = values.map(momentOf);
  const times = values.map(({ at }) => Date.parse(at));
  const kinds = new Map(
    values
      .flatMap(({ parts }) => parts)
      .filter(({ asset }) => !priceless.has(asset))
      .map((part) => [keyOf(part), part]),
  );
  const all = [...kinds.values()].map((part) => {
    const readings = readingsOf(part, moments);
    const last = readings.findLastIndex((reading) => reading !== undefined);
    const isRead = times[times.length - 1] - times[last] <= LONGEST_REST;
    return { part, readings, last: readings[last]!, isRead };
  });
  const read = all.filter(({ isRead }) => isRead);
  const own = new Set(read.map(({ part }) => part.contract));
  const isItsOwn = ({ part: { inside } }: { part: ValuePart }) =>
    inside === undefined || !own.has(inside);
  const counted = read.filter(isItsOwn);
  const known = counted.map(({ readings }) => readings);
  const unread = all
    .filter((one) => !one.isRead && one.last.usd > 0n && isItsOwn(one))
    .map(({ part }) => part.contract);
  let isPatched = false;
  const days = times.flatMap((at, index): Day[] => {
    const readings = known.map((all) =>
      all[index] === undefined
        ? { ...standIn(index, all, times), isRead: false }
        : { part: all[index], isGuess: false, isRead: true },
    );
    const parts = readings.map(({ part }) => part);
    const total = sum(parts);
    const unknown = sum(
      readings.flatMap(({ part, isGuess }) => (isGuess ? part : [])),
    );
    isPatched ||= readings.some(({ part, isRead }) => !isRead && part.usd > 0n);
    return unknown * LEAST_UNKNOWN > total
      ? []
      : [{ at, parts: parts.filter(({ usd }) => usd > 0n), total }];
  });
  return {
    days,
    isPatched,
    isShared: counted.length < read.length,
    unread: [...new Set(unread)],
  };
}

/** What one unit of each token was worth, as far as a value tells it. */
export type Prices = ReadonlyMap<string, Rate>;

// the last digit of it is then no more than a hundredth of a percent
const LEAST_TO_TELL = 10_000n;

export function pricesIn({ parts }: Value): Prices {
  const largest = new Map<string, ValuePart>();
  for (const part of parts) {
    // its digits are all there is, so the largest sum tells the price best
    const most = largest.get(part.asset)?.usd ?? 0n;
    if (part.usd >= LEAST_TO_TELL && part.usd > most && part.amount > 0n) {
      largest.set(part.asset, part);
    }
  }
  return new Map(
    [...largest].map(([asset, { usd, amount }]) => [
      asset,
      { n: usd, d: amount },
    ]),
  );
}

/** What a total can be divided by. */
export type Division = "token" | "contract";

export interface Share {
  /** the address of the token or of the contract */
  key: string;
  usd: bigint;
  amount: bigint;
}

/** What a total consists of, the largest first. */
export function sharesOf(parts: ValuePart[], by: Division): Share[] {
  const shares = new Map<string, Share>();
  for (const part of parts) {
    const key = by === "token" ? part.asset : part.contract;
    const { usd, amount } = shares.get(key) ?? { usd: 0n, amount: 0n };
    shares.set(key, {
      key,
      usd: usd + part.usd,
      amount: amount + part.amount,
    });
  }
  return [...shares.values()]
    .filter(({ usd }) => usd > 0n)
    .toSorted((a, b) => (a.usd < b.usd ? 1 : a.usd > b.usd ? -1 : 0));
}

/** How much of all is in the largest part, in thousandths. */
const largestOf = (shares: Share[]) =>
  shares.length === 0 ? 1000n : (shares[0].usd * 1000n) / sum(shares);

const ONE_SIDED = 900n;
const WHOLE = 990n; // from here on the rest is too little to draw

/** Whether one part is more than nine tenths of all, or all of it. */
export function isOneSided(shares: Share[]): boolean {
  return largestOf(shares) >= ONE_SIDED;
}

/**
 * The ways in which a total divides into more than one part, the one that
 * tells more first.
 */
export function divisionsOf(parts: ValuePart[]): Division[] {
  const [tokens, contracts] = [
    sharesOf(parts, "token"),
    sharesOf(parts, "contract"),
  ];
  const isDivided = (shares: Share[]) => largestOf(shares) < WHOLE;
  const ways = [
    ...(isDivided(tokens) ? ["token" as const] : []),
    ...(isDivided(contracts) ? ["contract" as const] : []),
  ];
  return isOneSided(tokens) && largestOf(contracts) < largestOf(tokens)
    ? ways.toReversed()
    : ways;
}

/** How much each of some parts was on a day, and all others after them. */
export function amountsOf(
  { parts, total }: Day,
  by: Division,
  keys: string[],
): bigint[] {
  const shares = new Map(sharesOf(parts, by).map(({ key, usd }) => [key, usd]));
  const named = keys.map((key) => shares.get(key) ?? 0n);
  return [...named, named.reduce((rest, usd) => rest - usd, total)];
}

const MOST_TIMES = 1000n; // it only tells that there was next to nothing before
const MANY = 10n; // from here on a multiple says more than a percentage

/** How an amount moved, in as few digits as an estimate deserves. */
export function movedText(
  before: bigint,
  after: bigint,
): { direction: Direction; text: string } | undefined {
  if (before <= 0n) {
    return undefined;
  }
  if (after >= before * MANY) {
    const times = after / before;
    return {
      direction: "up",
      text: times > MOST_TIMES ? "over 1,000x" : `${times}x`,
    };
  }
  const isUp = after > before;
  const moved = isUp ? after - before : before - after;
  const tenths = (moved * 1000n + before / 2n) / before;
  if (tenths === 0n) {
    return { direction: "same", text: moved === 0n ? "0%" : "<0.1%" };
  }
  const percent = (moved * 100n + before / 2n) / before;
  // all is lost only where nothing is left
  const whole = after > 0n && !isUp && percent === 100n ? 99n : percent;
  const text = tenths < 100n ? `${tenths / 10n}.${tenths % 10n}` : `${whole}`;
  return isUp
    ? { direction: "up", text: `+${text}%` }
    : { direction: "down", text: `-${text}%` };
}

const DOLLAR = 10_000_000n;
const MOST = 10n ** 12n; // more dollars than there are, so somebody is lying
const DOLLARS = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumSignificantDigits: 3,
});

/** A worth in as few digits as an estimate deserves. */
export function dollarText(usd: bigint): string {
  const dollars = (usd + DOLLAR / 2n) / DOLLAR;
  if (dollars > MOST) {
    return `over ${DOLLARS.format(MOST)}`;
  }
  return dollars === 0n && usd > 0n ? "less than $1" : DOLLARS.format(dollars);
}

/** The same as a figure among others, which has no room for words. */
export function dollarCell(usd: bigint): string {
  return dollarText(usd).replace("less than ", "<");
}

/** The same in a sentence, where it has to say that it is an estimate. */
export function aboutText(usd: bigint): string {
  const text = dollarText(usd);
  return text.startsWith("$") ? `about ${text}` : text;
}

const YEAR_MS = 300 * 24 * 60 * 60_000; // from here on a date needs its year

/** Writes the days of a span, with their year only where it can be mistaken. */
export function dayFormat(start: number, end: number): (at: number) => string {
  return end - start > YEAR_MS ? formatDay : formatDate;
}

/** The first moment of a comparison, seen from its last one. */
export function sinceText(start: number, end: number): string {
  return `since ${dayFormat(start, end)(start)}`;
}
