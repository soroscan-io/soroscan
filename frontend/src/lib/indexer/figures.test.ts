import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "@/lib/failover";
import { fetchFigures, fetchPastFigures } from "./figures";

const CONTRACT = "CBUVUGE7HY7AEBCYWG2GV5XCGP7D3THKR7VWCOPQEXYV2N45WWYCHTLD";
const TOKEN = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const OTHER = "CCFAGINF6GMNNPIHXDIUM6KOSDMTKIU5J67O5Y75MGOJAYVOVHYUP5ZB";
const LARGEST = String(2n ** 127n - 1n);

beforeEach(resetFailoverState);
afterEach(() => {
  vi.unstubAllGlobals();
});

function stub(figures: unknown) {
  const fetchMock = vi.fn(
    async (_url: unknown) => new Response(JSON.stringify({ figures })),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const figuresOf = (kind: string, said: object) => ({
  contract: CONTRACT,
  taken_at: "2026-12-31T10:00:00Z",
  ledger: 60_000_000,
  kind,
  [kind]: said,
});
const VAULT = {
  asset: TOKEN,
  total: "320452703201",
  shares: LARGEST,
  share_decimals: 13,
  strategy: OTHER,
  parts: [{ contract: OTHER, name: "USDC Blend", amount: "7", paused: true }],
  idle: "0",
};
const known = { contract: CONTRACT, takenAt: "2026-12-31T10:00:00Z" };

test("reads a vault without losing a digit", async () => {
  const fetchMock = stub([figuresOf("vault", VAULT)]);
  expect(await fetchFigures("mainnet", [CONTRACT, OTHER])).toEqual([
    {
      ...known,
      kind: "vault",
      asset: TOKEN,
      total: 320452703201n,
      shares: 2n ** 127n - 1n,
      strategy: OTHER,
      parts: [
        {
          contract: OTHER,
          name: "USDC Blend",
          amount: 7n,
          isPaused: true,
          isKnown: true,
        },
      ],
      idle: 0n,
    },
  ]);
  expect(String(fetchMock.mock.calls[0][0])).toMatch(
    `/contracts/figures?contracts=${CONTRACT},${OTHER}`,
  );
});

test("tells who names a contract, and counts it once", async () => {
  stub([{ ...figuresOf("vault", VAULT), of: OTHER, name: "Fixed" }]);
  const asked = Array<string>(101).fill(OTHER);
  const figures = await fetchFigures("mainnet", asked);
  expect(figures).toHaveLength(1);
  expect(figures[0]).toMatchObject({ ...known, of: OTHER, name: "Fixed" });

  stub([{ ...figuresOf("vault", VAULT), of: OTHER, name: 5 }]);
  await expect(fetchFigures("mainnet", [OTHER])).rejects.toThrow("malformed");
});

test("reads where a vault lends its money to, and whether that is proven", async () => {
  const part = { ...VAULT.parts[0], lent_to: TOKEN, is_known: false };
  stub([{ ...figuresOf("vault", { ...VAULT, parts: [part] }), open: true }]);
  const [vault] = await fetchFigures("mainnet", [CONTRACT]);
  expect(vault).toMatchObject({
    isOpen: true,
    parts: [{ lentTo: TOKEN, isKnown: false }],
  });
});

test("does not guess what a vault leaves open", async () => {
  stub([
    figuresOf("vault", { ...VAULT, asset: null, strategy: null, idle: null }),
  ]);
  const [vault] = await fetchFigures("mainnet", [CONTRACT]);
  expect(vault).toMatchObject({ total: 320452703201n });
  expect(vault).toHaveProperty("asset", undefined);
  expect(vault).toHaveProperty("strategy", undefined);
  expect(vault).toHaveProperty("idle", undefined);
});

test("reads what is owed to traders, which alone can be below zero", async () => {
  const owedIn = async (said: object) => {
    stub([figuresOf("vault", { ...VAULT, ...said })]);
    const [vault] = await fetchFigures("mainnet", [CONTRACT]);
    return vault.kind === "vault" && vault.owedToTraders;
  };
  expect(await owedIn({ owed_to_traders: "-3900000001" })).toBe(-3900000001n);
  expect(await owedIn({ owed_to_traders: LARGEST })).toBe(2n ** 127n - 1n);
  expect(await owedIn({ owed_to_traders: null })).toBe(undefined);
  expect(await owedIn({})).toBe(undefined);
  await expect(owedIn({ owed_to_traders: "--1" })).rejects.toThrow("malformed");
  await expect(owedIn({ owed_to_traders: -1 })).rejects.toThrow("malformed");
  await expect(owedIn({ total: "-1" })).rejects.toThrow("malformed");
});

test("reads the other kinds, and passes over one it does not know", async () => {
  stub([
    figuresOf("lending", {
      reserves: [{ asset: TOKEN, supplied: "9", borrowed: "4" }],
    }),
    figuresOf("pool", { tokens: [{ asset: TOKEN, amount: "3" }] }),
    figuresOf("insurance", {}),
    figuresOf("toString", {}),
    figuresOf("market", {
      asset: TOKEN,
      vault: OTHER,
      long: "5",
      short: "6",
      long_margin: "1",
      short_margin: "2",
      status: 0,
    }),
  ]);
  expect(await fetchPastFigures("mainnet", CONTRACT, 90)).toEqual([
    {
      ...known,
      kind: "lending",
      reserves: [{ asset: TOKEN, supplied: 9n, borrowed: 4n }],
    },
    { ...known, kind: "pool", tokens: [{ asset: TOKEN, amount: 3n }] },
    {
      ...known,
      kind: "market",
      asset: TOKEN,
      vault: OTHER,
      long: 5n,
      short: 6n,
      longMargin: 1n,
      shortMargin: 2n,
    },
  ]);
});

test.each([
  ["a number for an amount", { ...VAULT, total: 5 }],
  ["a negative amount", { ...VAULT, total: "-5" }],
  ["a fraction", { ...VAULT, shares: "1.5" }],
  ["no parts", { ...VAULT, parts: undefined }],
  ["an empty part", { ...VAULT, parts: [null] }],
  ["a number for a token", { ...VAULT, asset: 1 }],
])("refuses %s", async (_, vault) => {
  stub([figuresOf("vault", vault)]);
  await expect(fetchFigures("mainnet", [CONTRACT])).rejects.toThrow(
    "malformed",
  );
});

test.each([
  ["no list", undefined],
  ["an empty entry", [null]],
  ["figures without a time", [{ ...figuresOf("vault", VAULT), taken_at: "" }]],
  ["figures without content", [{ ...figuresOf("vault", VAULT), vault: null }]],
])("refuses %s", async (_, figures) => {
  stub(figures);
  await expect(fetchFigures("mainnet", [CONTRACT])).rejects.toThrow(
    "malformed",
  );
});

test("asks for many contracts in several requests", async () => {
  const fetchMock = stub([]);
  await fetchFigures("mainnet", Array<string>(101).fill(CONTRACT));
  const sizes = fetchMock.mock.calls.map(
    ([url]) => String(url).split("contracts=")[1].split(",").length,
  );
  expect(sizes).toEqual([100, 1]);
});
