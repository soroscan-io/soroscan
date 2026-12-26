import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { existsQuery } from "./existence";
import type { Found } from "./search";

const ACCOUNT = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const CONTRACT = "CBGSBKYMYO6OMGHQXXNOBRGVUDFUDVC2XLC3SXON5R2SNXILR7XCKKY3";
const HASH = "a".repeat(64);

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(status: number, body: object = {}) {
  const asked = vi.fn(
    async (_url: unknown, _init?: unknown) =>
      new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", asked);
  return asked;
}

const exists = (found: Found) =>
  new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }).fetchQuery(existsQuery("testnet", found));

test("asks the other network, not the one on screen", async () => {
  const asked = answer(200, { account_id: ACCOUNT, sequence: "1" });
  await exists({ type: "account", value: ACCOUNT }).catch(() => undefined);
  const { hostname, pathname } = new URL(String(asked.mock.calls[0][0]));
  expect(hostname).toContain("testnet");
  expect(pathname).toBe(`/accounts/${ACCOUNT}`);
});

test("an account, a transaction or a ledger that nobody has is not there", async () => {
  answer(404);
  await expect(exists({ type: "account", value: ACCOUNT })).resolves.toBe(
    false,
  );
  await expect(exists({ type: "tx", value: HASH })).resolves.toBe(false);
  answer(410); // a ledger from before the records begin
  await expect(exists({ type: "ledger", value: "5" })).resolves.toBe(false);
});

test("a token is there once it has a record, a contract once it has an entry", async () => {
  const token: Found = { type: "asset", value: `USDC-${ACCOUNT}` };
  answer(200, { _embedded: { records: [] } });
  await expect(exists(token)).resolves.toBe(false);
  answer(200, { _embedded: { records: [{ asset_code: "USDC" }] } });
  await expect(exists(token)).resolves.toBe(true);

  const contract: Found = { type: "contract", value: CONTRACT };
  const answerRpc = (entries: object[]) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const { id } = JSON.parse(String(init?.body)) as { id: unknown };
        const result = { entries, latestLedger: 10 };
        return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
      }),
    );
  answerRpc([]);
  await expect(exists(contract)).resolves.toBe(false);
  answerRpc([{ xdr: "AAAA", lastModifiedLedgerSeq: 3 }]);
  await expect(exists(contract)).resolves.toBe(true);
});

test("servers that do not answer say nothing about it", async () => {
  answer(503);
  await expect(exists({ type: "account", value: ACCOUNT })).rejects.toThrow();
});
