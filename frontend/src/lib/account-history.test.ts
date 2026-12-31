import { expect, test } from "vitest";
import {
  askIndex,
  isPast,
  joinPage,
  NOTHING,
  readPast,
  type HistoryPage,
  type HistoryRow,
  type HistoryStart,
} from "./account-history";
import type { OperationRecord, TxRecord } from "./horizon/client";
import type {
  PastTransaction,
  PastTransactionsPage,
  PastTransactionsQuery,
} from "./indexer/client";
import {
  isOlder,
  ledgerToken,
  placeText,
  readPlace,
  tokenOfPlace,
  type LedgerPlace,
} from "./ledger-place";
import { readRecent } from "./recent-history";

/** A transaction of the account, in a world where a ledger takes a minute. */
interface Made extends LedgerPlace {
  operations: number;
  /** in how many of them the account takes part, or else in all */
  own?: number;
  /**
   * the only one that has it: Horizon what failed, and the index what the
   * account only signed
   */
  onlyIn?: "horizon" | "index";
}

const MINUTE = 60_000;
const ZERO = Date.UTC(2026, 0, 1);
const closedAt = (ledger: number) =>
  new Date(ZERO + ledger * MINUTE).toISOString();

const ME = "GADQ";

const hashOf = ({ ledger, place }: LedgerPlace) =>
  (BigInt(ledger) * 1000n + BigInt(place)).toString(16).padStart(64, "0");

const newestFirst = (all: Made[]) =>
  all.toSorted((a, b) => (isOlder(a, b) ? 1 : -1));

/** Answers like Horizon, which has forgotten what is older than a ledger. */
function horizon(all: Made[], oldest: number, cursor?: string) {
  const known = newestFirst(all)
    .filter(({ ledger, onlyIn }) => ledger >= oldest && onlyIn !== "index")
    .map((made) => ({ ...made, token: tokenOfPlace(made) }))
    .filter(
      ({ token }) => cursor === undefined || BigInt(token) < BigInt(cursor),
    );
  const transactions = known.map(
    ({ token, operations, ...made }): TxRecord => ({
      hash: hashOf(made),
      paging_token: token,
      successful: true,
      source_account: ME,
      operation_count: operations,
      created_at: closedAt(made.ledger),
      fee_charged: "100",
    }),
  );
  const operations = known.flatMap(({ token, own, ...made }) =>
    Array.from({ length: own ?? made.operations }, (_, index) => {
      const id = String(BigInt(token) + BigInt(made.operations - index));
      return {
        id,
        paging_token: id,
        transaction_hash: hashOf(made),
        created_at: closedAt(made.ledger),
        source_account: ME,
        type: "payment",
      } satisfies OperationRecord;
    }),
  );
  return readRecent(ME, transactions.slice(0, 20), operations.slice(0, 40));
}

const pastOf = ({ ledger, place, operations }: Made): PastTransaction => ({
  ledger,
  place,
  operations,
  closedAt: closedAt(ledger),
  succeeded: true,
  kind: "payment",
  source: ME,
});

/** Answers like the index, which ends at a ledger. */
function index(
  all: Made[],
  last: number,
  { before = "", to }: PastTransactionsQuery,
): PastTransactionsPage {
  const below = readPlace(before);
  const found = newestFirst(all)
    .filter(({ ledger, onlyIn }) => ledger <= last && onlyIn !== "horizon")
    .filter((made) => !below || isOlder(made, below))
    .filter((made) => !to || closedAt(made.ledger) <= to);
  const shown = found.slice(0, 20);
  return {
    transactions: shown.map(pastOf),
    next: found.length > 20 ? placeText(shown[19]) : undefined,
    leftOut: 0,
    firstLedger: 2,
    lastLedger: last,
    lastClosedAt: closedAt(last),
  };
}

interface World {
  all: Made[];
  /** where the history of Horizon begins, which can change from page to page */
  oldest: number | ((page: number) => number);
  indexEnd?: number;
}

const FOREVER = 10_000;

/** Where a moment is for Horizon, in the way the search for it says so. */
function startAt(to: string, oldest: number): HistoryStart {
  const last = Math.floor((Date.parse(to) - ZERO) / MINUTE);
  return { cursor: last < oldest ? `${oldest}-0` : ledgerToken(last + 1) };
}

/** Turns all pages, from the newest on. */
async function walk(
  { all, oldest, indexEnd = FOREVER }: World,
  start: HistoryStart = {},
  from?: string,
): Promise<HistoryPage[]> {
  const pages: HistoryPage[] = [];
  const newest = index(all, indexEnd, {});
  for (let at: HistoryStart | undefined = start; at !== undefined;) {
    const begins = typeof oldest === "number" ? oldest : oldest(pages.length);
    const place: HistoryStart =
      at.to === undefined ? at : startAt(at.to, begins);
    const page = joinPage(
      isPast(place) ? NOTHING : await horizon(all, begins, place.cursor),
      readPast(index(all, indexEnd, askIndex(at, newest))),
      from,
    );
    pages.push(page);
    at = page.next === undefined ? undefined : { cursor: page.next };
  }
  return pages;
}

const namesOf = (pages: HistoryPage[]) =>
  pages.flatMap(({ rows }) => rows.map(({ place }) => placeText(place)));

/** Each of them once, the newest first. */
const inOrder = (all: Made[]) => newestFirst(all).map(placeText);

const isInHorizon = ({ ledger, onlyIn }: Made, oldest: number) =>
  ledger >= oldest && onlyIn !== "index";
const isInIndex = ({ ledger, onlyIn }: Made, last: number) =>
  ledger <= last && onlyIn !== "horizon";

/** Gives the same numbers in every run. */
function numbersFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

const LONG = 100; // more operations than are asked for with a page

/** Some transactions, a few of them in the same ledger, and gaps in both sources. */
function make(seed: number): Made[] {
  const below = numbersFrom(seed + 1);
  const gaps = below(4); // in none, some or most of what there is
  const all: Made[] = [];
  let ledger = 100;
  let place = 0;
  for (let count = below(90); count > 0; count--) {
    const isSameLedger = below(3) === 0;
    ledger += isSameLedger ? 0 : 1 + below(4);
    place = isSameLedger ? place + 1 + below(3) : below(5);
    const operations = below(4) > 0 ? 1 : 1 + below(below(5) === 0 ? LONG : 12);
    all.push({
      ledger,
      place,
      operations,
      own: below(3) > 0 ? undefined : below(operations + 1),
      onlyIn: below(4) >= gaps ? undefined : below(3) ? "index" : "horizon",
    });
  }
  return all;
}

const WORLDS = Array.from({ length: 1_000 }, (_, seed) => {
  const all = make(seed);
  const below = numbersFrom(seed + 5_000);
  const newest = all.at(-1)?.ledger ?? 100;
  return {
    all,
    below,
    newest,
    indexEnd: newest + 3 - below(20),
    oldest: 98 + below(newest - 90),
  };
});

/** What a row should be told by, and which transaction it is. */
const told = ({ place, entry }: HistoryRow) =>
  `${placeText(place)} ${entry ? "horizon" : "index"}`;

test("every page joins what both sources have, once and in order", async () => {
  for (const { all, oldest, indexEnd } of WORLDS) {
    const pages = await walk({ all, oldest, indexEnd });
    const rows = pages.flatMap(({ rows }) => rows);
    const wanted = newestFirst(all)
      .filter((made) => isInHorizon(made, oldest) || isInIndex(made, indexEnd))
      .map(
        (made) =>
          `${placeText(made)} ${isInHorizon(made, oldest) ? "horizon" : "index"}`,
      );
    expect(rows.map(told)).toEqual(wanted);
  }
});

test("another server that keeps less or more can take over on any page", async () => {
  for (const { all, below, newest, indexEnd } of WORLDS) {
    const servers = [0, 98 + below(newest - 90), 98 + below(newest - 90)];
    const names = namesOf(
      await walk({ all, indexEnd, oldest: () => servers[below(3)] }),
    );
    expect(names).toEqual(names.toSorted(byPlace));
    expect(new Set(names).size).toBe(names.length);
    const always = Math.max(...servers);
    const wanted = all.filter(
      (made) => isInHorizon(made, always) || isInIndex(made, indexEnd),
    );
    expect(names).toEqual(expect.arrayContaining(inOrder(wanted)));
  }
});

const byPlace = (a: string, b: string) =>
  isOlder(readPlace(a)!, readPlace(b)!) ? 1 : -1;

test("no page has more rows than fit on it, and only the last can be empty", async () => {
  for (const { all, oldest, indexEnd } of WORLDS) {
    const pages = await walk({ all, oldest, indexEnd });
    const sizes = pages.map(({ rows }) => rows.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(20);
    expect(sizes.slice(0, -1)).not.toContain(0);
  }
});

test("the list ends with the wanted days, and tells what came before", async () => {
  for (const { all, below, newest, oldest, indexEnd } of WORLDS) {
    const [first, last] = [98 + below(newest - 90), 98 + below(newest - 90)];
    const known = newestFirst(all).filter(
      (made) => isInHorizon(made, oldest) || isInIndex(made, indexEnd),
    );
    const pages = await walk(
      { all, oldest, indexEnd },
      { to: closedAt(last) },
      closedAt(first),
    );
    expect(namesOf(pages)).toEqual(
      inOrder(known.filter(({ ledger }) => ledger >= first && ledger <= last)),
    );
    const before = known.find(({ ledger }) => ledger < first && ledger <= last);
    expect(pages.at(-1)?.next).toBeUndefined();
    expect(pages.at(-1)?.before).toBe(before && closedAt(before.ledger));
  }
});

const tx = (ledger: number, place: number, operations = 1): Made => ({
  ledger,
  place,
  operations,
});

test("a page has as many transactions, however long they are", async () => {
  const all = Array.from({ length: 30 }, (_, step) => tx(100 + step, 4, 100));
  const [page, other] = await walk({ all, oldest: 0, indexEnd: 50 });

  expect(namesOf([page])).toEqual(inOrder(all.slice(10)));
  expect(page.next).toBe(tokenOfPlace(all[10]));
  expect(namesOf([other])).toEqual(inOrder(all.slice(0, 10)));
});

test("Horizon is not asked again once all that it has was shown", async () => {
  const all = Array.from({ length: 50 }, (_, step) => tx(100 + step, 0));
  const pages = await walk({ all, oldest: 135 });

  expect(pages.map(({ rows }) => rows.length)).toEqual([20, 20, 10]);
  expect(pages.map(({ next }) => next)).toEqual(["130-0", "110-0", undefined]);
});

test("what of Horizon does not fit on a page is asked for again", async () => {
  const all = Array.from({ length: 30 }, (_, step) => tx(100 + step, 0)).map(
    (made): Made => (made.ledger % 2 ? { ...made, onlyIn: "index" } : made),
  );
  const [page, other] = await walk({ all, oldest: 0 });

  expect(namesOf([page])).toEqual(inOrder(all.slice(10)));
  expect(page.next).toBe(tokenOfPlace(tx(110, 0)));
  expect(namesOf([other])).toEqual(inOrder(all.slice(0, 10)));
});

test("a source that gave no answer is left out, and asked again below", async () => {
  const all = Array.from({ length: 30 }, (_, step) => tx(100 + step, 0));
  const recent = await horizon(all, 120);
  const older = readPast(index(all, 125, {}));

  const withoutIndex = joinPage(recent, undefined);
  expect(namesOf([withoutIndex])).toEqual(inOrder(all.slice(20)));
  expect(withoutIndex.next).toBeUndefined();

  const withoutHorizon = joinPage(undefined, older);
  expect(namesOf([withoutHorizon])).toEqual(inOrder(all.slice(6, 26)));
  expect(isPast({ cursor: withoutHorizon.next })).toBe(false);
  expect(withoutHorizon.next).toBe(tokenOfPlace(tx(106, 0)));
});

test("the index is asked for what is below a page, and not above its end", () => {
  const newest = index([], 150, {});
  expect(askIndex({}, newest)).toEqual({});
  expect(askIndex({ cursor: "120-3" }, newest)).toEqual({ before: "120-3" });
  expect(askIndex({ cursor: tokenOfPlace(tx(150, 3)) }, newest)).toEqual({
    before: "150-3",
  });
  expect(askIndex({ cursor: ledgerToken(151) }, newest)).toEqual({});
  expect(askIndex({ to: closedAt(149) }, newest)).toEqual({
    to: closedAt(149),
  });
  expect(askIndex({ to: closedAt(150) }, newest)).toEqual({});
  // as long as nobody knows where it ends
  expect(askIndex({ cursor: ledgerToken(151) })).toEqual({ before: "151-0" });
  expect(askIndex({ to: closedAt(150) })).toEqual({ to: closedAt(150) });
});
