import { expect, test } from "vitest";
import type { Figures } from "@/lib/indexer/figures";
import type { Value, ValuePart } from "@/lib/indexer/value";
import {
  aboutText,
  amountsOf,
  countedIn,
  divisionsOf,
  dollarCell,
  dollarText,
  historyOf,
  isOneSided,
  isRecent,
  movedText,
  pricesIn,
  sharesOf,
  sinceText,
  unprovenIn,
  unreadIn,
  worthsIn,
} from "./value";

const DOLLAR = 10_000_000n;

const part = (
  contract: string,
  asset: string,
  usd: number,
  more: Partial<ValuePart> = {},
): ValuePart => ({
  contract,
  asset,
  amount: BigInt(usd),
  usd: BigInt(usd) * DOLLAR,
  ...more,
});
const on = (
  date: number,
  parts: ValuePart[],
  unpriced: Value["unpriced"] = [],
): Value => ({
  at: `2026-12-${String(date).padStart(2, "0")}T00:00:00Z`,
  parts,
  unpriced,
});
const dollarsOf = (values: Value[]) =>
  historyOf(values).days.map(({ at, total }) => [
    new Date(at).getUTCDate(),
    Number(total / DOLLAR),
  ]);

test("adds up what all contracts keep on each day", () => {
  const values = [
    on(1, [part("A", "XLM", 60), part("B", "USDC", 40)]),
    on(2, [part("A", "XLM", 50), part("B", "USDC", 70)]),
  ];
  expect(dollarsOf(values)).toEqual([
    [1, 100],
    [2, 120],
  ]);
  expect(historyOf(values)).toMatchObject({
    isPatched: false,
    isShared: false,
  });
  expect(historyOf([]).days).toEqual([]);
});

test("the last reading of a contract stands in for a week", () => {
  const small = part("B", "USDC", 20);
  const values = [
    on(1, [part("A", "XLM", 500), small]),
    on(2, [small]),
    on(8, [small]),
    on(9, [small]),
    on(10, [part("A", "XLM", 900), small]),
  ];
  expect(dollarsOf(values)).toEqual([
    [1, 520],
    [2, 520],
    [8, 520],
    [10, 920],
  ]);
  expect(historyOf(values).isPatched).toBe(true);
});

test("nothing grows only because it is read since then", () => {
  const large = part("A", "XLM", 1000);
  const little = [on(1, [large]), on(2, [large, part("B", "USDC", 40)])];
  expect(dollarsOf(little)).toEqual([
    [1, 1040],
    [2, 1040],
  ]);
  const much = [on(1, [large]), on(2, [large, part("B", "USDC", 400)])];
  expect(dollarsOf(much)).toEqual([[2, 1400]]);
});

test("a contract that was read without a token had none of it", () => {
  const values = [
    on(1, [part("A", "XLM", 50)]),
    on(2, [part("A", "XLM", 50), part("A", "USDC", 50)]),
  ];
  expect(dollarsOf(values)).toEqual([
    [1, 50],
    [2, 100],
  ]);
});

test("a day on which a large part had no price yet is left out", () => {
  const values = [
    on(1, [part("A", "XLM", 50)], [{ contract: "A", asset: "USDC" }]),
    on(2, [part("A", "XLM", 50), part("A", "USDC", 50)]),
  ];
  expect(dollarsOf(values)).toEqual([[2, 100]]);
});

test("what has no price now is in no day before either", () => {
  const values = [
    on(1, [part("A", "XLM", 50), part("A", "CORN", 50)]),
    on(2, [part("A", "XLM", 50)], [{ contract: "A", asset: "CORN" }]),
  ];
  expect(dollarsOf(values)).toEqual([
    [1, 50],
    [2, 50],
  ]);
});

test("what lies in another of the contracts counts once", () => {
  const values = [
    on(1, [
      part("A", "USDC", 30, { inside: "B" }),
      part("A", "USDC", 5, { inside: "elsewhere" }),
      part("B", "USDC", 100),
    ]),
  ];
  expect(dollarsOf(values)).toEqual([[1, 105]]);
  expect(historyOf(values).isShared).toBe(true);
});

test("a price is what the largest sum of a token tells", () => {
  const prices = pricesIn(
    on(1, [
      part("A", "XLM", 1, { amount: 9n }),
      part("B", "XLM", 10, { amount: 100n }),
      part("C", "DUST", 0),
    ]),
  );
  expect(prices.get("XLM")).toEqual({ n: 10n * DOLLAR, d: 100n });
  expect(prices.has("DUST")).toBe(false);
});

test("a sum too small to tell a price tells none", () => {
  const prices = pricesIn(
    on(1, [
      part("A", "TINY", 0, { amount: 3n, usd: 1n }),
      part("A", "XLM", 0, { amount: 1n, usd: 1n }),
      part("B", "XLM", 10, { amount: 100n }),
    ]),
  );
  expect([...prices]).toEqual([["XLM", { n: 10n * DOLLAR, d: 100n }]]);
});

test("what was not read for too long is in none of the days, and now stays", () => {
  const large = part("A", "XLM", 100);
  const old = part("B", "USDC", 40);
  const values = Array.from({ length: 30 }, (_, index) =>
    on(index + 1, index < 18 ? [large, old] : [large]),
  );
  expect(dollarsOf(values)).toEqual(values.map((_, index) => [index + 1, 100]));
  expect(historyOf(values).unread).toEqual(["B"]);
  const sooner = values.slice(0, 25);
  expect(dollarsOf(sooner).at(-1)).toEqual([25, 140]);
  expect(historyOf(sooner).unread).toEqual([]);
});

test("money counts where it lies unless that was not read for too long", () => {
  const inside = part("A", "USDC", 30, { inside: "B" });
  const values = [on(1, [inside, part("B", "USDC", 100)]), on(12, [inside])];
  expect(dollarsOf(values)).toEqual([
    [1, 30],
    [12, 30],
  ]);
  expect(historyOf(values)).toMatchObject({ unread: ["B"], isShared: false });
});

test("names what keeps something by a reading too old to count", () => {
  const poolOf = (contract: string, date: number, amount: bigint): Figures => ({
    contract,
    takenAt: `2026-12-${String(date).padStart(2, "0")}T00:00:00Z`,
    kind: "pool",
    tokens: [{ asset: "XLM", amount }],
  });
  const figures = [
    poolOf("OLD", 10, 5n),
    poolOf("EMPTY", 10, 0n),
    poolOf("NEW", 25, 5n),
  ];
  expect(unreadIn(figures, on(30, []), ["B", "OLD"])).toEqual(["B", "OLD"]);
  expect(unreadIn(figures, on(30, []), [])).toEqual(["OLD"]);
});

test("a reading can stand for now for a week", () => {
  const at = "2026-12-01T00:00:00Z";
  expect(isRecent(at, Date.parse("2026-12-08T00:00:00Z"))).toBe(true);
  expect(isRecent(at, Date.parse("2026-12-08T00:00:01Z"))).toBe(false);
});

test("tells what counts of a contract that claims more", () => {
  const claimOf = (contract: string) => ({
    contract,
    asset: "XLM",
    isUnproven: true,
  });
  const countedOf = countedIn(
    on(
      1,
      [part("A", "XLM", 5), part("B", "XLM", 5), part("C", "XLM", 0)],
      [claimOf("B"), claimOf("C"), claimOf("D")],
    ),
  );
  expect(["A", "B", "C", "D", "E"].map(countedOf)).toEqual([
    { usd: 5n * DOLLAR, isUnproven: false },
    { usd: 5n * DOLLAR, isUnproven: true },
    { usd: undefined, isUnproven: true },
    { usd: undefined, isUnproven: true },
    { usd: undefined, isUnproven: false },
  ]);
  expect(countedIn()("A")).toEqual({ usd: undefined, isUnproven: false });
});

const PARTS = [
  part("A", "XLM", 10),
  part("A", "USDC", 60),
  part("B", "USDC", 30),
  part("B", "NONE", 0),
];

test("divides a total by token and by contract", () => {
  const usdOf = (by: "token" | "contract") =>
    sharesOf(PARTS, by).map(({ key, usd }) => [key, Number(usd / DOLLAR)]);
  expect(usdOf("token")).toEqual([
    ["USDC", 90],
    ["XLM", 10],
  ]);
  expect(usdOf("contract")).toEqual([
    ["A", 70],
    ["B", 30],
  ]);
  const day = { at: 0, parts: PARTS, total: 100n * DOLLAR };
  expect(amountsOf(day, "token", ["XLM", "GONE"])).toEqual([
    10n * DOLLAR,
    0n,
    90n * DOLLAR,
  ]);
});

test("the division that tells more goes first, and none where all is one", () => {
  expect(divisionsOf(PARTS)).toEqual(["contract", "token"]);
  expect(divisionsOf([part("A", "XLM", 40), part("B", "USDC", 60)])).toEqual([
    "token",
    "contract",
  ]);
  expect(divisionsOf([part("A", "XLM", 1), part("A", "USDC", 999)])).toEqual(
    [],
  );
  expect(divisionsOf([])).toEqual([]);
  expect(isOneSided(sharesOf(PARTS, "token"))).toBe(true);
  expect(isOneSided(sharesOf(PARTS, "contract"))).toBe(false);
  expect(isOneSided([])).toBe(true);
});

test.each([
  [0n, 5n, undefined],
  [100n, 100n, "0%"],
  [10_000n, 10_001n, "<0.1%"],
  [1_000n, 1_023n, "+2.3%"],
  [1_000n, 995n, "-0.5%"],
  [303n, 300n, "-1.0%"],
  [100n, 40n, "-60%"],
  [10_000n, 1n, "-99%"],
  [100n, 0n, "-100%"],
  [100n, 350n, "+250%"],
  [100n, 1_250n, "12x"],
])("from %s to %s is %s", (before, after, text) => {
  expect(movedText(before, after)?.text).toBe(text);
});

test.each([
  [0n, "$0"],
  [1n, "less than $1"],
  [12n * DOLLAR, "$12"],
  [32_045n * DOLLAR, "$32K"],
  [17_685_000n * DOLLAR, "$17.7M"],
  [2n ** 127n, "over $1T"],
])("writes %s as %s", (usd, text) => {
  expect(dollarText(usd)).toBe(text);
});

test("says that dollars are an estimate", () => {
  expect(aboutText(12n * DOLLAR)).toBe("about $12");
  expect(aboutText(1n)).toBe("less than $1");
});

test("a year is named only where a day could be mistaken", () => {
  const now = Date.parse("2026-12-31T12:00:00Z");
  expect(sinceText(Date.parse("2026-12-02T12:00:00Z"), now)).toBe(
    "since Dec 2",
  );
  expect(sinceText(Date.parse("2026-01-02T12:00:00Z"), now)).toBe(
    "since Jan 2, 2026",
  );
});

test("a claim without a proof takes no other money of its token out", () => {
  const claim = { contract: "B", asset: "USDC", isUnproven: true };
  const values = [
    on(1, [part("A", "USDC", 5)], [claim]),
    on(2, [part("A", "USDC", 6)], [claim]),
  ];
  expect(historyOf(values).days.map(({ total }) => total / DOLLAR)).toEqual([
    5n,
    6n,
  ]);
  expect([...unprovenIn(values[1])]).toEqual(["B"]);
});

test("a contract that was read as empty has nothing, not an unknown amount", () => {
  const values = [
    on(1, [part("A", "XLM", 5), part("B", "XLM", 5)]),
    { ...on(2, [part("A", "XLM", 5)]), empty: ["B"] },
  ];
  expect(historyOf(values).days.map(({ total }) => total / DOLLAR)).toEqual([
    10n,
    5n,
  ]);
});

test("a contract is worth what it put elsewhere too", () => {
  const value = on(1, [
    part("A", "XLM", 5, { inside: "B" }),
    part("A", "XLM", 1),
    part("B", "XLM", 7),
  ]);
  expect([...worthsIn(value)]).toEqual([
    ["A", 6n * DOLLAR],
    ["B", 7n * DOLLAR],
  ]);
});

test("a start from next to nothing is no number to read", () => {
  expect(movedText(1n, 1000n)?.text).toBe("1000x");
  expect(movedText(1n, 962_547n)?.text).toBe("over 1,000x");
});

test("a cell has no room for words", () => {
  expect(dollarCell(1n)).toBe("<$1");
  expect(dollarCell(0n)).toBe(dollarText(0n));
  expect(dollarCell(75_000_000n * 10_000_000n)).toBe("$75M");
});
