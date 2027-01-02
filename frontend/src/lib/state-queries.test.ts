// @vitest-environment node
import { StrKey } from "@stellar/stellar-sdk/base";
import * as xdr from "@stellar/stellar-sdk/xdr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "./failover";
import {
  answerFrom,
  contractAddress,
  instance,
  ownCode,
  pair,
  symbol,
} from "./ledger-entry.fixture";
import { createQueryClient } from "./queries";
import { answeredStateQuery, sinceQuery, statesQuery } from "./state-queries";

// the list of networks looks at the address of the page
vi.hoisted(() =>
  vi.stubGlobal("window", { location: { hostname: "soroscan.io" } }),
);

const { ScVal } = xdr;
const contractOf = (seed: number) =>
  StrKey.encodeContract(new Uint8Array(32).fill(seed));
const [RUNNER, FIRST, SECOND, VAULT, SILENT] = [1, 2, 3, 4, 5].map(contractOf);
const LENDING = Uint8Array.from(
  "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e".match(
    /../g,
  )!,
  (byte) => parseInt(byte, 16),
);

const pool = (contract: string, status: number) =>
  instance(contract, ownCode(LENDING), [
    pair(symbol("Admin"), ScVal.scvAddress(contractAddress(RUNNER))),
    pair(
      symbol("Config"),
      ScVal.scvMap([pair(symbol("status"), ScVal.scvU32(status))]),
    ),
  ]);
const paused = (contract: string, isPaused: boolean) =>
  instance(contract, ownCode(), [
    pair(ScVal.scvVec([symbol("Paused")]), ScVal.scvBool(isPaused)),
  ]);

const call = (contract: string, status: number, day: string, hash: string) => ({
  tx_hash: hash.repeat(64),
  ledger: 100,
  closed_at: `2027-01-${day}T00:00:00Z`,
  function: "set_status",
  args: [contract, status],
  fee_charged: "100",
});

/** Lets the ledger hold these entries, and the index know of these calls. */
function serve(
  entries: string[],
  calls: object[] | number,
  simulated: object = {},
): string[] {
  const answer = answerFrom(entries);
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.body === undefined) {
      asked.push(new URL(url).pathname + new URL(url).search);
      return typeof calls === "number"
        ? new Response("{}", { status: calls })
        : new Response(JSON.stringify({ transactions: calls }));
    }
    const { id, method, params } = JSON.parse(String(init.body));
    asked.push(method);
    const result =
      method === "getLedgerEntries" ? answer(params.keys) : simulated;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  return asked;
}

beforeEach(resetFailoverState);
afterEach(() => vi.unstubAllGlobals());

const read = (contracts: string[]) =>
  createQueryClient().fetchQuery({
    ...statesQuery("mainnet", contracts),
    retry: false,
  });

test("many contracts are read at once, each with its own state", async () => {
  const asked = serve(
    [
      pool(FIRST, 2),
      pool(SECOND, 1),
      paused(VAULT, true),
      instance(SILENT, ownCode()),
    ],
    [],
  );
  const states = await read([FIRST, SECOND, VAULT, SILENT]);
  expect(
    Object.fromEntries([...states].map(([id, { stopped }]) => [id, stopped])),
  ).toEqual({
    [FIRST]: "No new loans",
    [SECOND]: undefined,
    [VAULT]: "Paused",
  });
  expect(states.has(SILENT)).toBe(false);
  expect(asked).toEqual(["getLedgerEntries"]);
});

const since = (status: string) =>
  createQueryClient().fetchQuery({
    ...sinceQuery("mainnet", FIRST, { pool: { status, runner: RUNNER } }),
    retry: false,
  });

test("a pool is paused since the newest call that set this state", async () => {
  serve(
    [],
    [
      call(SECOND, 2, "03", "c"),
      call(FIRST, 2, "02", "b"),
      call(FIRST, 2, "01", "a"),
    ],
  );
  expect(await since("2")).toEqual({
    at: "2027-01-02T00:00:00Z",
    txHash: "b".repeat(64),
  });
});

test("a call that set something else does not date a state", async () => {
  serve([], [call(FIRST, 2, "02", "b"), call(FIRST, 3, "01", "a")]);
  expect(await since("3")).toBeNull();
});

test("nobody is asked since when an open pool is open", () => {
  const isAsked = (status: string, runner?: string) =>
    sinceQuery("mainnet", FIRST, { pool: { status, runner } }).enabled;
  expect(isAsked("1", RUNNER)).toBe(false);
  expect(isAsked("2")).toBe(false);
  expect(isAsked("2", RUNNER)).toBe(true);
});

test("a contract that is gone or says nothing is left out", async () => {
  serve([instance(SILENT, ownCode())], []);
  expect(await read([SILENT, FIRST])).toEqual(new Map());
});

const answered = (result: object) => {
  serve([], [], result);
  return createQueryClient().fetchQuery({
    ...answeredStateQuery("mainnet", VAULT, "paused"),
    retry: false,
  });
};
const answer = (value: xdr.ScVal) => ({
  results: [{ xdr: value.toXdr("base64") }],
});

test("a contract is taken at its word, and only for a yes or a no", async () => {
  expect((await answered(answer(ScVal.scvBool(true))))?.stopped).toBe("Paused");
  expect(await answered(answer(ScVal.scvBool(false)))).toEqual({});
  expect(await answered(answer(ScVal.scvU32(1)))).toBeNull();
  expect(await answered({ error: "HostError: MissingValue" })).toBeNull();
});
