// @vitest-environment node
import { StrKey } from "@stellar/stellar-sdk/base";
import * as xdr from "@stellar/stellar-sdk/xdr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { assetContract } from "./asset-contract";
import type { InstanceEntry } from "./contract";
import { resetFailoverState } from "./failover";
import { fetchHoldings, fetchTokenDetails, tokensToCheck } from "./holdings";
import { NO_LABELS, type Labels } from "./labels";
import {
  answerFrom,
  assetBalance,
  balance,
  builtIn,
  i128,
  instance,
  ownCode,
  pair,
  string,
  symbol,
} from "./ledger-entry.fixture";
import { XLM } from "./market";
import { NETWORKS } from "./network";
import { createQueryClient, ERROR_BACKOFF_MS, holdingsQuery } from "./queries";
import type { ScDisplay } from "./scval";

// the library does not take the byte arrays of a simulated browser, and the
// list of networks looks at the address of the page
vi.hoisted(() =>
  vi.stubGlobal("window", { location: { hostname: "soroscan.io" } }),
);

const { xlmContract } = NETWORKS.mainnet;
const CIRCLE = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const USDC = { code: "USDC", issuer: CIRCLE };
const usdcContract = assetContract("mainnet", "USDC", CIRCLE);

// what a lending pool holds of XLM and of a token with code of its own, and
// how that token describes itself, as mainnet had it
const POOL = "CBXRNDQMAJFG4VUKMKFEMFS75UUXE2SPSNV4LEEFCSNBCN66PYRWBKXO";
const XLM_HELD =
  "AAAABgAAAAAAAAABJbT82FmuwvpjSEOMSJs8PBDJi20hvk/TyzDLaJU++XcAAAAQAAAAAQAAAAIAAAAPAAAAB0JhbGFuY2UAAAAAEgAAAAFvFo4MAkpuVopiikYWX+0pcmpPk2vFkIUUmhE33n4jYAAAAAEAAAARAAAAAQAAAAMAAAAPAAAABmFtb3VudAAAAAAACgAAAAAAAAAAAAADM2ixbkQAAAAPAAAACmF1dGhvcml6ZWQAAAAAAAAAAAABAAAADwAAAAhjbGF3YmFjawAAAAAAAAAA";
const SHARES = "CBI7UCH5KGSVQRO5H4SUCZUTZABCITZLRHQQZTWL2TK4RZ72TAR6IHRV";
const SHARES_HELD =
  "AAAABgAAAAAAAAABUfoI/VGlWEXdPyVBZpPIAiRPK4nhDM7L1NXI5/qYI+QAAAAQAAAAAQAAAAIAAAAPAAAAB0JhbGFuY2UAAAAAEgAAAAFvFo4MAkpuVopiikYWX+0pcmpPk2vFkIUUmhE33n4jYAAAAAEAAAAKAAAAAAAAAAEzcN7h5a1P4A==";
const SHARES_INSTANCE =
  "AAAABgAAAAAAAAABUfoI/VGlWEXdPyVBZpPIAiRPK4nhDM7L1NXI5/qYI+QAAAAUAAAAAQAAABMAAAAAWv0Vd0FLMYP3Oxv/C1NhGre6cfw5SMh05YjVZJahZ30AAAABAAAAAwAAAA8AAAAITUVUQURBVEEAAAARAAAAAQAAAAMAAAAPAAAACGRlY2ltYWxzAAAAAwAAABIAAAAPAAAABG5hbWUAAAAOAAAAB2RlSlRSU1kAAAAADwAAAAZzeW1ib2wAAAAAAA4AAAAHZGVKVFJTWQAAAAAQAAAAAQAAAAEAAAAPAAAABUFkbWluAAAAAAAAEgAAAAAAAAAAM8OKdrUAytexuygIgdsRk4B/45qe65edC68nG8JOl8EAAAAQAAAAAQAAAAEAAAAPAAAAC1RvdGFsU3VwcGx5AAAAAAoAAAAAAAZBbYICWDluQgpA";

const contractOf = (seed: number) =>
  StrKey.encodeContract(new Uint8Array(32).fill(seed));

/** A provider with these entries and nothing else, and what it was asked. */
function serve(...entries: string[]): string[][] {
  const answer = answerFrom(entries);
  const asked: string[][] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { id, params } = JSON.parse(String(init.body));
    asked.push(params.keys);
    const result = answer(params.keys);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  return asked;
}

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("reads what a pool holds from the entries of its tokens", async () => {
  serve(XLM_HELD, SHARES_HELD, SHARES_INSTANCE);
  const tokens = new Map([
    [SHARES, undefined],
    [usdcContract, USDC],
    [xlmContract, XLM],
  ]);
  await expect(fetchHoldings("mainnet", POOL, tokens)).resolves.toEqual({
    checked: 3,
    held: [
      {
        token: xlmContract,
        asset: XLM,
        amount: 3519334673988n,
        decimals: 7,
        isFrozen: false,
      },
      {
        token: SHARES,
        symbol: "deJTRSY",
        amount: 22153451628837818336n,
        decimals: 18,
        isFrozen: false,
      },
    ],
  });
});

test("XLM comes first, then what is known by name, and nothing that is empty", async () => {
  const [other, empty] = [contractOf(1), contractOf(2)];
  serve(
    balance(other, POOL, i128(5n)),
    balance(empty, POOL, i128(0n)),
    balance(usdcContract, POOL, i128(7n)),
    XLM_HELD,
  );
  const tokens = new Map([
    [other, undefined],
    [empty, undefined],
    [usdcContract, USDC],
    [xlmContract, XLM],
  ]);
  const { held, checked } = await fetchHoldings("mainnet", POOL, tokens);
  expect(held.map(({ token }) => token)).toEqual([
    xlmContract,
    usdcContract,
    other,
  ]);
  expect(checked).toBe(4);
  // it says nothing about itself, so nobody can know how much that is
  expect(held.at(-1)).toEqual({ token: other, amount: 5n, isFrozen: false });
});

test("a balance that the issuer froze is marked", async () => {
  serve(balance(usdcContract, POOL, assetBalance(9n, false)));
  const tokens = new Map([[usdcContract, USDC]]);
  const { held } = await fetchHoldings("mainnet", POOL, tokens);
  expect(held).toMatchObject([{ amount: 9n, isFrozen: true }]);
});

test("finds the name and the decimals wherever a token keeps them", async () => {
  const [separate, together, asset] = [1, 2, 3].map(contractOf);
  const u32 = (value: number) => xdr.ScVal.scvU32(value);
  serve(
    ...[separate, together, asset].map((token) =>
      balance(token, POOL, i128(1n)),
    ),
    instance(separate, ownCode(), [
      pair(xdr.ScVal.scvVec([symbol("Decimals")]), u32(6)),
      pair(xdr.ScVal.scvVec([symbol("Symbol")]), string("ICE")),
    ]),
    instance(together, ownCode(), [
      pair(
        xdr.ScVal.scvVec([symbol("Meta")]),
        xdr.ScVal.scvMap([
          pair(symbol("decimals"), u32(99)), // more than an amount can have
          pair(symbol("symbol"), string("POOL")),
        ]),
      ),
    ]),
    instance(asset, builtIn(), [
      pair(
        symbol("METADATA"),
        xdr.ScVal.scvMap([pair(symbol("name"), string(`EURX:${CIRCLE}`))]),
      ),
    ]),
  );
  const tokens = new Map(
    [separate, together, asset].map((token) => [token, undefined]),
  );
  const { held } = await fetchHoldings("mainnet", POOL, tokens);
  const common = { amount: 1n, isFrozen: false };
  expect(held).toEqual([
    {
      ...common,
      token: asset,
      asset: { code: "EURX", issuer: CIRCLE },
      decimals: 7,
    },
    { ...common, token: separate, symbol: "ICE", decimals: 6 },
    { ...common, token: together, symbol: "POOL" },
  ]);
});

test("tells what a token is without a look at any balance", async () => {
  const gone = contractOf(1);
  const asked = serve(SHARES_INSTANCE);
  const details = await fetchTokenDetails("mainnet", [SHARES, gone]);
  expect(details).toEqual(
    new Map([[SHARES, { symbol: "deJTRSY", decimals: 18 }]]),
  );
  expect(asked.map((keys) => keys.length)).toEqual([2]);
});

test("asks for no more at once than a provider answers", async () => {
  const asked = serve(XLM_HELD);
  const tokens = new Map([
    ...Array.from(
      { length: 250 },
      (_, index) => [contractOf(index), undefined] as const,
    ),
    [xlmContract, XLM] as const,
  ]);
  const { held, checked } = await fetchHoldings("mainnet", POOL, tokens);
  expect(asked.map((keys) => keys.length)).toEqual([200, 51]);
  expect(held).toHaveLength(1);
  expect(checked).toBe(251);
});

test("no answer is a failure, not an empty contract", async () => {
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
  await expect(
    fetchHoldings("mainnet", POOL, new Map([[xlmContract, XLM]])),
  ).rejects.toThrow();
});

test("without the list of tokens a contract is looked at all the same, and again later", async () => {
  const query = holdingsQuery("mainnet", POOL, {
    executable: { kind: "stellarAsset" },
    storage: [],
  });
  const ask = async (list: Response) => {
    const answer = answerFrom([XLM_HELD]);
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.body === undefined) {
        return list;
      }
      const { id, params } = JSON.parse(String(init.body));
      return Response.json({ id, result: answer(params.keys) });
    });
    const client = createQueryClient();
    const { held, checked, hasList } = await client.fetchQuery(query);
    const { queryKey, refetchInterval } = query;
    const again = (refetchInterval as (asked: unknown) => number | false)(
      client.getQueryCache().find({ queryKey }),
    );
    return { held: held.length, checked, hasList, again };
  };
  const ofXlm = { held: 1, checked: 1 };
  expect(await ask(new Response("{}", { status: 404 }))).toEqual({
    ...ofXlm,
    hasList: false,
    again: ERROR_BACKOFF_MS,
  });
  expect(await ask(Response.json({ names: [], reports: [] }))).toEqual({
    ...ofXlm,
    hasList: true,
    again: false,
  });
});

const word = (text: string): ScDisplay => ({ kind: "text", type: "sym", text });
const named = (address: string): ScDisplay => ({
  kind: "address",
  type: "address",
  address,
});

test("looks at XLM, at known tokens, and at what the contract names", () => {
  const [inKey, inList, share, router] = [1, 2, 3, 4].map(contractOf);
  const storage: InstanceEntry["storage"] = [
    {
      key: { kind: "vec", type: "vec", items: [named(inKey)] },
      value: word("x"),
    },
    {
      key: word("Config"),
      value: {
        kind: "map",
        type: "map",
        entries: [
          {
            key: word("tokens"),
            value: { kind: "vec", type: "vec", items: [named(inList)] },
          },
          { key: word("usdc"), value: named(usdcContract) },
          { key: word("admin"), value: named(CIRCLE) },
        ],
      },
    },
  ];
  const labels = {
    names: new Map([
      [share, { name: "Share", kind: "protocol", source: "", tags: ["token"] }],
      [router, { name: "Router", kind: "protocol", source: "" }],
      [CIRCLE, { name: "Circle", kind: "issuer", source: "", tags: ["token"] }],
    ]),
    reports: new Map(),
    projects: new Map([["circle", { tokens: [USDC] }]]),
  } as unknown as Labels;
  const executable = { kind: "wasm", wasmHash: "" } as const;
  const tokens = tokensToCheck("mainnet", { executable, storage }, labels);
  expect(new Map(tokens)).toEqual(
    new Map([
      [share, undefined],
      [inKey, undefined],
      [inList, undefined],
      [usdcContract, USDC],
      [xlmContract, XLM],
    ]),
  );
  // where there is no list, only XLM and its own words are left
  expect(
    tokensToCheck("testnet", { executable, storage: [] }, NO_LABELS),
  ).toEqual(new Map([[NETWORKS.testnet.xlmContract, XLM]]));
});
