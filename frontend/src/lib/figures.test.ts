import { expect, test } from "vitest";
import {
  areOpposite,
  formatKept,
  formatShort,
  isEmpty,
  isOld,
  keepsForOthers,
  mainVault,
  ofKind,
  outcomeOf,
  readHourly,
  readingsOf,
  resultSpots,
  resultText,
  shareText,
  tokensIn,
} from "./figures";
import type { Figures, Market, Pool, Vault } from "./indexer/figures";

const day = (date: number) =>
  `2026-12-${String(date).padStart(2, "0")}T00:00:00Z`;

const vault = (
  total: bigint,
  shares: bigint,
  more: Partial<Figures<Vault>> = {},
): Figures<Vault> => ({
  kind: "vault",
  contract: "V",
  takenAt: day(10),
  asset: "USDC",
  total,
  shares,
  parts: [],
  ...more,
});
const pool = (contract: string, tokens: Pool["tokens"]): Figures<Pool> => ({
  kind: "pool",
  contract,
  takenAt: day(10),
  tokens,
});
const market = (long: bigint, short: bigint): Figures<Market> => ({
  kind: "market",
  contract: "M",
  takenAt: day(10),
  asset: "USDC",
  vault: "V",
  long,
  short,
  longMargin: 1n,
  shortMargin: 1n,
});

test.each([
  [320_452_703_201n, 7, "32,045.27"],
  [7n, 7, "0.0000007"],
  [1_234_567n, 7, "0.12345"],
  [0n, 7, "0"],
  [10_000_000n, 7, "1"],
  [5n, 0, "5"],
  [125n, 1, "12.5"],
  [2_500_000_000n * 10n ** 7n, 7, "2.5 billion"],
  [2n ** 127n - 1n, 38, "1.7"],
  [2n ** 127n - 1n, 0, "over 1,000,000 trillion"],
])("writes %s with %s decimals as %s", (amount, decimals, text) => {
  expect(formatKept(amount, decimals)).toBe(text);
});

test.each([
  [0n, 10n, "0%"],
  [5n, 0n, "0%"],
  [1n, 1_000n, "<1%"],
  [999n, 1_000n, ">99%"],
  [1_000n, 1_000n, "100%"],
  [615n, 1_000n, "62%"],
])("says that %s of %s is %s", (part, whole, text) => {
  expect(shareText(part, whole)).toBe(text);
});

const resultsOf = (readings: Figures<Vault>[]) => outcomeOf(readings).results;

test("what became of a deposit is the change of one share", () => {
  const results = resultsOf([
    vault(1_000_000n, 1_000_000_000_000n, { takenAt: day(1) }),
    // twice as much of both is a deposit, not a gain
    vault(2_000_000n, 2_000_000_000_000n, { takenAt: day(2) }),
    vault(1_960_000n, 2_000_000_000_000n, { takenAt: day(3) }),
    vault(2_100_000n, 2_000_000_000_000n, { takenAt: day(4) }),
  ]);
  expect(results.map(({ change }) => resultText(change))).toEqual([
    "0%",
    "0%",
    "-2%",
    "+5%",
  ]);
});

test("a vault that was empty in between starts anew", () => {
  const results = resultsOf([
    vault(1_000_000n, 1_000_000n, { takenAt: day(1) }),
    vault(1n, 0n, { takenAt: day(2) }),
    vault(3_000_000n, 1_000_000n, { takenAt: day(3) }),
    vault(3_030_000n, 1_000_000n, { takenAt: day(4) }),
  ]);
  expect(results).toEqual([
    { takenAt: day(3), change: 0n },
    { takenAt: day(4), change: 10_000n },
  ]);
});

test("a vault with too little in it has no result", () => {
  // one unit more would look like a gain of a third
  expect(resultsOf([vault(3n, 3_000_000n), vault(4n, 3_000_000n)])).toEqual([]);
  expect(resultsOf([vault(1n, 0n)])).toEqual([]);
});

const TRADED = { strategy: "M" };
const changesOf = (outcome: ReturnType<typeof outcomeOf>) =>
  outcome.results.map(({ takenAt, change }) => [takenAt, resultText(change)]);

test("what is owed to traders is taken off before readings are compared", () => {
  const owing = (owedToTraders: bigint, date: number, total = 1_000_000n) =>
    vault(total, 1_000_000n, { ...TRADED, takenAt: day(date), owedToTraders });
  const outcome = outcomeOf(
    [
      // it tells nothing of what was owed then, so it is not comparable
      vault(900_000n, 1_000_000n, { ...TRADED, takenAt: day(1) }),
      owing(0n, 2),
      owing(20_000n, 3, 1_005_000n),
      owing(-10_000n, 4),
      owing(1_000_001n, 5),
    ],
    market(1n, 1n),
  );
  expect(outcome.isBeforeTrades).toBe(false);
  expect(changesOf(outcome)).toEqual([
    [day(2), "0%"],
    [day(3), "-1.5%"],
    [day(4), "+1%"],
    [day(5), "-100%"],
  ]);
});

test("a result without what is owed to traders is marked as such", () => {
  const readings = [
    vault(1_000_000n, 1_000_000n, { ...TRADED, takenAt: day(1) }),
    vault(1_005_000n, 1_000_000n, { ...TRADED, takenAt: day(2) }),
  ];
  const before = [
    [day(1), "0%"],
    [day(2), "+0.5%"],
  ];
  const against = outcomeOf(readings, market(1n, 1n));
  expect(against.isBeforeTrades).toBe(true);
  expect(changesOf(against)).toEqual(before);
  // no link that both sides name, so there is nothing to leave out
  expect(outcomeOf(readings).isBeforeTrades).toBe(false);

  // a single reading that tells it can be compared with none
  const [first, last] = readings;
  const once = outcomeOf([first, { ...last, owedToTraders: 9_000n }]);
  expect(once.isBeforeTrades).toBe(true);
  expect(changesOf(once)).toEqual(before);
});

test.each([
  [0n, "0%"],
  [99n, "less than 0.01%"],
  [-99n, "less than 0.01%"],
  [100n, "+0.01%"],
  [-4_251n, "-0.43%"],
  [1_234_567n, "+123.46%"],
  [-1_000_000n, "-100%"],
])("writes %s millionths as %s", (change, text) => {
  expect(resultText(change)).toBe(text);
});

test("only readings of the same token are compared, the newest last", () => {
  const latest = vault(5n, 5n, { takenAt: day(5) });
  const before = vault(4n, 4n, { takenAt: day(4) });
  expect(
    readingsOf(latest, [
      vault(9n, 9n, { takenAt: day(3), asset: "EURC" }),
      before,
      market(1n, 1n),
      latest,
    ]),
  ).toEqual([before, latest]);
  expect(readingsOf(latest, [])).toEqual([latest]);
});

test("a drawing of results has its zero where nothing is won or lost", () => {
  const at = (change: bigint, date: number) => ({
    takenAt: day(date),
    change,
  });
  expect(resultSpots([at(0n, 1), at(-30_000n, 2), at(10_000n, 3)])).toEqual({
    zero: 0.25,
    ends: [
      { y: 0, change: 10_000n },
      { y: 1, change: -30_000n },
    ],
    spots: [
      { x: 0, y: 0.25 },
      { x: 0.5, y: 1 },
      { x: 1, y: 0 },
    ],
  });
  // what hardly moves does not look wild
  expect(resultSpots([at(0n, 1), at(0n, 2)])).toEqual({
    zero: 0.5,
    ends: [
      { y: 0, change: 1_000n },
      { y: 1, change: -1_000n },
    ],
    spots: [
      { x: 0, y: 0.5 },
      { x: 1, y: 0.5 },
    ],
  });
  // an end too close to the zero is not named
  expect(resultSpots([at(0n, 1), at(-20_000n, 2)]).ends).toEqual([
    { y: 1, change: -20_000n },
  ]);
  const { spots, zero } = resultSpots([at(0n, 1), at(100n, 2)]);
  expect(zero - spots[1].y).toBeCloseTo(0.05);
});

test("nothing is in it when nobody has a claim on what is there", () => {
  const lending = (supplied: bigint): Figures => ({
    kind: "lending",
    contract: "L",
    takenAt: day(1),
    reserves: [
      { asset: "XLM", supplied: 0n, borrowed: 0n },
      { asset: "USDC", supplied, borrowed: 0n },
    ],
  });
  expect(isEmpty(vault(1n, 0n))).toBe(true);
  expect(isEmpty(vault(1n, 1n))).toBe(false);
  expect(isEmpty(market(0n, 0n))).toBe(true);
  expect(isEmpty(market(0n, 1n))).toBe(false);
  expect(isEmpty(lending(0n))).toBe(true);
  expect(isEmpty(lending(1n))).toBe(false);
  expect(isEmpty(pool("P", [{ asset: "XLM", amount: 0n }]))).toBe(true);
});

test("picks those of one kind", () => {
  const all = [vault(1n, 1n), market(1n, 1n), pool("P", [])];
  expect(ofKind(all, "market")).toEqual([all[1]]);
  expect(ofKind(all, "lending")).toEqual([]);
});

test("names every token once", () => {
  const tokens = [
    { asset: "XLM", amount: 1n },
    { asset: "USDC", amount: 1n },
  ];
  expect(
    tokensIn([
      pool("P", tokens),
      vault(1n, 1n),
      vault(1n, 1n, { asset: undefined }),
    ]),
  ).toEqual(["USDC", "XLM"]);
});

test("a project is about a vault when that is all it keeps", () => {
  const main = vault(9n, 9n);
  const old = vault(1n, 0n, { contract: "old" });
  expect(mainVault([old, main, market(1n, 1n)])).toBe(main);
  expect(mainVault([main, vault(1n, 1n, { contract: "other" })])).toBe(
    undefined,
  );
  expect(mainVault([main, pool("P", [{ asset: "XLM", amount: 1n }])])).toBe(
    undefined,
  );
  expect(mainVault([old])).toBe(undefined);
});

test("a vault stands against traders only when both sides say so", () => {
  const bets = market(1n, 1n);
  const against = vault(1n, 1n, { strategy: "M" });
  expect(areOpposite(against, bets)).toBe(true);
  expect(areOpposite(vault(1n, 1n), bets)).toBe(false);
  expect(areOpposite(against, { ...bets, vault: "other" })).toBe(false);
  expect(areOpposite(against, undefined)).toBe(false);
});

test("knows when a reading should have been followed by another", () => {
  const reading = vault(1n, 1n, { takenAt: "2026-12-10T10:00:00Z" });
  expect(isOld(reading, Date.parse("2026-12-10T12:00:00Z"))).toBe(false);
  expect(isOld(reading, Date.parse("2026-12-10T14:00:00Z"))).toBe(true);
});

test("the public list tells which contracts keep something", () => {
  const known = { name: "A", kind: "protocol", source: "" };
  expect(keepsForOthers({ ...known, tags: ["old", "vault"] })).toBe(true);
  expect(keepsForOthers({ ...known, tags: ["router"] })).toBe(false);
  expect(keepsForOthers(known)).toBe(false);
  expect(keepsForOthers()).toBe(false);
});

test("what is not on the list and keeps little is read once a day only", () => {
  const vault = (contract: string, of?: string) => ({
    kind: "vault" as const,
    contract,
    of,
    takenAt: "2026-12-31T10:00:00Z",
    total: 1n,
    shares: 1n,
    parts: [],
  });
  const all = [vault("LISTED"), vault("LARGE", "F"), vault("SMALL", "F")];
  const worths = new Map([
    ["LARGE", 10_000_000_000n],
    ["SMALL", 9_999_999_999n],
  ]);
  const hourly = (known?: ReadonlyMap<string, bigint>) =>
    readHourly(all, known).map(({ contract }) => contract);
  expect(hourly(worths)).toEqual(["LISTED", "LARGE"]);
  expect(hourly()).toEqual(["LISTED"]);
});

test("an amount beside its dollars is as short as it can be", () => {
  const short = (amount: bigint) => formatShort(amount, 7);
  const ONE = 10_000_000n;
  expect(short(700_123_456n * ONE)).toBe("700.1M");
  expect(short(664_354n * ONE + 1_234_567n)).toBe("664,354");
  expect(short(5n * ONE + 1_700_000n)).toBe("5.17");
  expect(short(8n)).toBe("0.0000008");
  expect(short(0n)).toBe("0");
});
