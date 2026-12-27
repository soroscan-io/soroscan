import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  callsPerLedger,
  fetchHealth,
  fetchLedgerEntries,
  fetchRpcTransaction,
  rpcCall,
} from "./client";
import { resetFailoverState, UpstreamError } from "@/lib/failover";

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubRpc(reply: (requestId: number) => object) {
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { id: number };
    return new Response(JSON.stringify(reply(request.id)), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

test("sends a well-formed json-rpc request and unwraps the result", async () => {
  const fetchMock = stubRpc((id) => ({
    jsonrpc: "2.0",
    id,
    result: {
      status: "healthy",
      latestLedger: 123,
      latestLedgerCloseTime: 1,
      oldestLedger: 1,
      oldestLedgerCloseTime: 1,
      ledgerRetentionWindow: 120960,
    },
  }));

  const health = await fetchHealth("testnet");

  expect(health.latestLedger).toBe(123);
  const sent = JSON.parse(
    String((fetchMock.mock.calls[0][1] as RequestInit).body),
  );
  expect(sent).toMatchObject({ jsonrpc: "2.0", method: "getHealth" });
  expect(typeof sent.id).toBe("number");
});

test("returns a legitimate null result", async () => {
  stubRpc((id) => ({ jsonrpc: "2.0", id, result: null }));

  await expect(rpcCall<null>("testnet", "getSomething")).resolves.toBeNull();
});

test("surfaces object-shaped json-rpc errors", async () => {
  stubRpc((id) => ({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "method not found" },
  }));

  await expect(rpcCall("testnet", "getBogus")).rejects.toThrowError(
    /method not found/,
  );
});

test("surfaces string-shaped provider errors", async () => {
  stubRpc((id) => ({ jsonrpc: "2.0", id, error: "rate limited" }));

  await expect(rpcCall("testnet", "getHealth")).rejects.toThrowError(
    /rate limited/,
  );
});

test("rejects a response with no result member", async () => {
  stubRpc((id) => ({ jsonrpc: "2.0", id }));

  await expect(rpcCall("testnet", "getHealth")).rejects.toThrowError(
    /no result/,
  );
});

test("rejects a response whose id does not match the request", async () => {
  stubRpc((id) => ({ jsonrpc: "2.0", id: id + 1, result: {} }));

  await expect(rpcCall("testnet", "getHealth")).rejects.toThrowError(
    /id mismatch/,
  );
});

test("returns getTransaction NOT_FOUND as a valid answer", async () => {
  const fetchMock = stubRpc((id) => ({
    jsonrpc: "2.0",
    id,
    result: { status: "NOT_FOUND" },
  }));

  const tx = await fetchRpcTransaction("testnet", "beef".repeat(16));

  expect(tx.status).toBe("NOT_FOUND");
  const sent = JSON.parse(
    String((fetchMock.mock.calls[0][1] as RequestInit).body),
  );
  expect(sent).toMatchObject({
    method: "getTransaction",
    params: { hash: "beef".repeat(16) },
  });
});

test("rejects a malformed getTransaction body instead of returning it", async () => {
  stubRpc((id) => ({ jsonrpc: "2.0", id, result: {} }));

  const failure = await fetchRpcTransaction("testnet", "beef".repeat(16)).catch(
    (error) => error,
  );

  expect(failure).toBeInstanceOf(UpstreamError);
  expect(String(failure)).toMatch(/malformed/);
});

const ENTRY = { xdr: "AAAA", lastModifiedLedgerSeq: 7, liveUntilLedgerSeq: 9 };

test("entries come with the ledger that the provider had read by then", async () => {
  stubRpc((id) => ({ id, result: { entries: [ENTRY], latestLedger: 8 } }));
  await expect(fetchLedgerEntries("testnet", ["key"])).resolves.toEqual({
    entries: [
      { dataXdr: "AAAA", lastModifiedLedgerSeq: 7, liveUntilLedgerSeq: 9 },
    ],
    latestLedger: 8,
  });
});

test.each([
  {},
  { latestLedger: 8 },
  { entries: [ENTRY] },
  { entries: [ENTRY], latestLedger: "8" },
  { entries: [{ ...ENTRY, xdr: undefined }], latestLedger: 8 },
])("rejects entries that are not all there: %j", async (result) => {
  stubRpc((id) => ({ id, result }));
  await expect(fetchLedgerEntries("testnet", ["key"])).rejects.toThrow(
    /malformed/,
  );
});

test("rejects a malformed getHealth body instead of returning it", async () => {
  stubRpc((id) => ({ jsonrpc: "2.0", id, result: {} }));

  const failure = await fetchHealth("testnet").catch((error) => error);

  expect(failure).toBeInstanceOf(UpstreamError);
  expect(String(failure)).toMatch(/malformed/);
});

test.each([
  { error: { code: -32603, message: "internal error" } },
  { error: "rate limited" },
  {},
])("a 200 without an answer moves on to the next provider: %j", async (bad) => {
  const fetchMock = vi
    .fn()
    .mockImplementationOnce(async () => Response.json(bad))
    .mockImplementation(async () => Response.json({ result: "answer" }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(rpcCall("mainnet", "getSomething")).resolves.toBe("answer");
  await expect(rpcCall("mainnet", "getSomething")).resolves.toBe("answer");

  const urls = fetchMock.mock.calls.map(([url]) => String(url));
  expect(urls[1]).not.toBe(urls[0]);
  expect(urls[2]).toBe(urls[1]);
});

test("a call every provider would refuse is sent once", async () => {
  const fetchMock = stubRpc((id) => ({
    id,
    error: { code: -32602, message: "invalid params" },
  }));

  await expect(rpcCall("mainnet", "getSomething")).rejects.toThrowError(
    /invalid params/,
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("counts contract calls per ledger only where both numbers are there", () => {
  const stats = (sorobanInclusionFee?: object) => ({
    inclusionFee: { p50: "100", max: "", min: "", p90: "", p99: "" },
    latestLedger: 1,
    sorobanInclusionFee,
  });
  const counts = { transactionCount: "4476", ledgerCount: 50 };
  expect(callsPerLedger(stats(counts))).toBe(89.52);
  expect(callsPerLedger(stats({ ...counts, ledgerCount: 0 }))).toBeUndefined();
  expect(callsPerLedger(stats({ ledgerCount: 50 }))).toBeUndefined();
  expect(callsPerLedger(stats())).toBeUndefined();
});
