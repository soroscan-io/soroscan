import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "@/lib/failover";
import { fetchValue } from "./value";

beforeEach(resetFailoverState);
afterEach(() => {
  vi.unstubAllGlobals();
});

const LARGEST = String(2n ** 127n - 1n);
const PART = { contract: "A", asset: "XLM", amount: LARGEST, usd: "12.5" };
const VALUE = {
  at: "2026-12-31T10:00:00Z",
  parts: [
    PART,
    { ...PART, inside: "B" },
    { ...PART, asset: "BEET", inside: null },
  ],
  unpriced: [
    { contract: "A", asset: "CORN" },
    { contract: "B", asset: null },
  ],
};

function stub(answer: (url: URL) => unknown) {
  const fetchMock = vi.fn(
    async (url: string) =>
      new Response(JSON.stringify({ values: answer(new URL(url)) })),
  );
  vi.stubGlobal("fetch", fetchMock);
  return () =>
    fetchMock.mock.calls.map(([url]) => {
      const { pathname, search } = new URL(url);
      return pathname + search;
    });
}

test("reads amounts and dollars without losing a digit", async () => {
  const asked = stub(() => [VALUE]);
  const known = {
    contract: "A",
    asset: "XLM",
    amount: 2n ** 127n - 1n,
    usd: 125_000_000n,
  };
  expect(
    await fetchValue("mainnet", { contracts: ["A", "B"], days: 30 }),
  ).toEqual([
    {
      at: VALUE.at,
      parts: [known, { ...known, inside: "B" }, { ...known, asset: "BEET" }],
      unpriced: [{ contract: "A", asset: "CORN" }, { contract: "B" }],
      empty: [],
    },
  ]);
  await fetchValue("mainnet", {});
  expect(asked()).toEqual([
    "/contracts/value?contracts=A,B&days=30",
    "/contracts/value",
  ]);
});

test("adds up what one contract says of a token more than once", async () => {
  const some = (amount: string, usd: string, more: object = {}) => ({
    contract: "A",
    asset: "XLM",
    amount,
    usd,
    ...more,
  });
  stub(() => [
    {
      ...VALUE,
      parts: [
        some("100", "100"),
        some("7", "7", { inside: "B" }),
        some("50", "50.5"),
        some("3", "3", { inside: "B" }),
      ],
    },
  ]);
  const [{ parts }] = await fetchValue("mainnet", {});
  expect(parts.map(({ amount, usd, inside }) => [amount, usd, inside])).toEqual(
    [
      [150n, 1_505_000_000n, undefined],
      [10n, 100_000_000n, "B"],
    ],
  );
});

test("reads who names a contract, and what that one calls itself", async () => {
  const brought = { contract: "N", of: "A", name: "\u202eFixed" };
  stub(() => [
    {
      ...VALUE,
      parts: [{ ...PART, ...brought }],
      unpriced: [{ ...brought, asset: "CORN", name: null }],
    },
  ]);
  const [{ parts, unpriced }] = await fetchValue("mainnet", {});
  expect(parts).toMatchObject([brought]);
  expect(unpriced).toEqual([{ contract: "N", of: "A", asset: "CORN" }]);
});

test("tells what is empty and what is only claimed", async () => {
  stub(() => [
    {
      ...VALUE,
      parts: [{ contract: "E", asset: null, amount: "0", usd: "0" }],
      unpriced: [{ contract: "A", asset: "XLM", unproven: true }],
    },
  ]);
  const [value] = await fetchValue("mainnet", {});
  expect(value).toMatchObject({
    parts: [],
    empty: ["E"],
    unpriced: [{ contract: "A", asset: "XLM", isUnproven: true }],
  });
  stub(() => [{ ...VALUE, parts: [{ ...PART, asset: null }] }]);
  await expect(fetchValue("mainnet", {})).rejects.toThrow("malformed");
});

test("counts once what two parts of a question bring along", async () => {
  stub(() => [{ ...VALUE, parts: [PART, { ...PART, asset: "BEET" }] }]);
  const contracts = Array.from({ length: 101 }, (_, index) => `C${index}`);
  const [{ parts, unpriced }] = await fetchValue("mainnet", { contracts });
  expect(parts.map(({ asset }) => asset)).toEqual(["XLM", "BEET"]);
  expect(unpriced).toHaveLength(2);
});

test("asks for many contracts in parts, and puts their days together", async () => {
  const contracts = Array.from({ length: 101 }, (_, index) => `C${index}`);
  const asked = stub(({ searchParams }) => {
    const [contract] = searchParams.get("contracts")!.split(",");
    const at = (time: string) => ({
      at: time,
      parts: [{ ...PART, contract }],
      unpriced: [],
    });
    return contract === "C0"
      ? [at("2026-12-30T23:00:00Z"), at("2026-12-31T10:00:00Z")]
      : [at("2026-12-31T10:05:00Z")];
  });
  const values = await fetchValue("mainnet", { contracts });
  expect(asked()).toHaveLength(2);
  expect(
    values.map(({ at, parts }) => [at, parts.map(({ contract }) => contract)]),
  ).toEqual([
    ["2026-12-30T23:00:00Z", ["C0"]],
    ["2026-12-31T10:05:00Z", ["C0", "C100"]],
  ]);
});

test.each([
  { ...VALUE, at: "yesterday" },
  { ...VALUE, parts: [{ ...PART, amount: 5 }] },
  { ...VALUE, parts: [{ ...PART, amount: "-5" }] },
  { ...VALUE, parts: [{ ...PART, usd: "much" }] },
  { ...VALUE, parts: [{ ...PART, inside: 1 }] },
  { ...VALUE, parts: [{ ...PART, of: 1 }] },
  { ...VALUE, parts: [{ ...PART, name: {} }] },
  { ...VALUE, unpriced: [{ asset: "CORN" }] },
  { ...VALUE, unpriced: undefined },
])("refuses what it cannot read", async (value) => {
  stub(() => [value]);
  await expect(fetchValue("mainnet", { contracts: ["A"] })).rejects.toThrow(
    /malformed/,
  );
});
