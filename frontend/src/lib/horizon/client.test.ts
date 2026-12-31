import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  fetchAccount,
  fetchAccountOperations,
  fetchAccountTransactions,
  fetchAccountPayments,
  fetchBestSale,
  fetchCandles,
  fetchTrades,
  fetchTransactionMeta,
  fetchLatestLedgers,
  fetchLedger,
  fetchOldestLedger,
  fetchTransaction,
  NotFoundError,
} from "./client";
import { resetFailoverState, UpstreamError } from "@/lib/failover";

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function response(status: number, body = "{}") {
  return new Response(body, { status });
}

test("builds the query string and hits the first provider", async () => {
  const fetchMock = vi.fn(async (_url: unknown, _init?: unknown) =>
    response(200, '{"_embedded":{"records":[]}}'),
  );
  vi.stubGlobal("fetch", fetchMock);

  await fetchLatestLedgers("testnet", 3);

  expect(fetchMock.mock.calls[0][0]).toBe(
    "https://horizon-testnet.stellar.org/ledgers?order=desc&limit=3",
  );
});

test("maps 404 to NotFoundError instead of a provider failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(404, '{"title":"Resource Missing"}')),
  );

  await expect(fetchAccount("testnet", "GMISSING")).rejects.toBeInstanceOf(
    NotFoundError,
  );
});

test("fails over to the second horizon on 500", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(response(500))
    .mockResolvedValueOnce(response(200, '{"_embedded":{"records":[]}}'));
  vi.stubGlobal("fetch", fetchMock);

  const page = await fetchLatestLedgers("mainnet", 1);

  expect(page._embedded.records).toEqual([]);
  expect(String(fetchMock.mock.calls[1][0])).toContain(
    "horizon.stellar.lobstr.co",
  );
});

test("a list in an unknown shape is no answer, so the next provider is asked", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(response(200, '{"_embedded":{}}'))
    .mockResolvedValueOnce(response(200, '{"_embedded":{"records":[]}}'));
  vi.stubGlobal("fetch", fetchMock);

  const page = await fetchLatestLedgers("mainnet", 1);

  expect(page._embedded.records).toEqual([]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("a list that no provider gives in a known shape is a failure", async () => {
  for (const body of ["null", "[]", "{}", '{"_embedded":{"records":{}}}']) {
    resetFailoverState();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(200, body)),
    );

    await expect(fetchLatestLedgers("mainnet", 1)).rejects.toThrow(/malformed/);
  }
});

test("maps other non-ok statuses to UpstreamError with the status", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(400, '{"title":"Bad Request"}')),
  );

  const failure = await fetchLatestLedgers("testnet", 1).catch(
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(UpstreamError);
  expect((failure as UpstreamError).status).toBe(400);
});

const VALID_TX = {
  hash: "beef".repeat(16),
  paging_token: "1",
  successful: true,
  source_account: "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI",
  source_account_sequence: "203069091936010245",
  created_at: "2026-08-24T10:00:00Z",
  fee_charged: "200",
  max_fee: "1000",
  memo_type: "none",
  operation_count: 1,
  ledger: 64000123,
};

test("returns a well-formed transaction unchanged", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(200, JSON.stringify(VALID_TX))),
  );

  const tx = await fetchTransaction("testnet", VALID_TX.hash);

  expect(tx.hash).toBe(VALID_TX.hash);
  expect(tx.operation_count).toBe(1);
});

test("rejects a transaction body missing the fields the page renders", async () => {
  for (const body of [
    "{}",
    '{"_embedded":{"records":[]}}',
    "null",
    JSON.stringify({ ...VALID_TX, hash: 42 }),
    JSON.stringify({ ...VALID_TX, successful: "yes" }),
    JSON.stringify({ ...VALID_TX, fee_charged: null }),
    JSON.stringify({ ...VALID_TX, operation_count: "1" }),
  ]) {
    resetFailoverState();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(200, body)),
    );

    const failure = await fetchTransaction("testnet", VALID_TX.hash).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(UpstreamError);
    expect(String(failure)).toMatch(/malformed/);
  }
});

test("rejects a ledger body that would reach the page as a non-string hash", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(200, '{"sequence":1,"closed_at":"x"}')),
  );

  const failure = await fetchLedger("testnet", "1").catch(
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(UpstreamError);
  expect(String(failure)).toMatch(/malformed/);
});

const ACCOUNT_BODY = JSON.stringify({
  id: "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI",
  account_id: "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI",
  sequence: "203069091936010245",
  subentry_count: 2,
  last_modified_ledger: 64000123,
  balances: [{ balance: "12.5000000", asset_type: "native" }],
  signers: [
    {
      key: "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI",
      weight: 1,
      type: "ed25519_public_key",
    },
  ],
  thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  flags: {
    auth_required: false,
    auth_revocable: false,
    auth_immutable: false,
    auth_clawback_enabled: false,
  },
});

test("an account keeps its int64 fields as strings", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(200, ACCOUNT_BODY)),
  );

  const account = await fetchAccount("testnet", "GADQ");

  expect(account.sequence).toBe("203069091936010245");
  expect(account.balances[0].balance).toBe("12.5000000");
});

test("a body of the wrong shape is an upstream error, not an account", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(200, '{"account_id":"GADQ"}')),
  );

  await expect(fetchAccount("testnet", "GADQ")).rejects.toBeInstanceOf(
    UpstreamError,
  );
});

test("account history pages from a cursor and keeps failed operations", async () => {
  const fetchMock = vi.fn(async (_url: unknown, _init?: unknown) =>
    response(200, '{"_embedded":{"records":[]}}'),
  );
  vi.stubGlobal("fetch", fetchMock);

  const page = { limit: 20, cursor: "275000000000000000" };
  const [own, joined] = [false, true].map((hasTransactions) => ({
    ...page,
    hasTransactions,
  }));
  await fetchAccountTransactions("testnet", "GADQ", page);
  await fetchAccountOperations("testnet", "GADQ", own);
  await fetchAccountOperations("testnet", "GADQ", joined);

  const account = "https://horizon-testnet.stellar.org/accounts/GADQ";
  const query =
    "?order=desc&limit=20&include_failed=true&cursor=275000000000000000";
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    `${account}/transactions${query}`,
    `${account}/operations${query}`,
    `${account}/operations${query}&join=transactions`,
  ]);
});

test("the first page of history asks for no cursor at all", async () => {
  const fetchMock = vi.fn(async (_url: unknown, _init?: unknown) =>
    response(200, '{"_embedded":{"records":[]}}'),
  );
  vi.stubGlobal("fetch", fetchMock);

  await fetchAccountTransactions("testnet", "GADQ", { limit: 20 });

  expect(fetchMock.mock.calls[0][0]).not.toContain("cursor");
});

test("an account without recent activity has an empty history", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(404, '{"title":"Resource Missing"}')),
  );

  const empty = { _embedded: { records: [] } };
  expect(
    await fetchAccountTransactions("testnet", "GADQ", { limit: 20 }),
  ).toEqual(empty);
  expect(
    await fetchAccountPayments("testnet", "GADQ", "desc", undefined, false),
  ).toEqual(empty);
});

test("the meta comes from whichever provider still keeps one", async () => {
  // SDF's Horizon runs with transaction meta off, so the first answer is a
  // valid transaction with no meta in it; the next provider has it
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(response(200, '{"hash":"abc"}'))
    .mockResolvedValueOnce(
      response(200, '{"hash":"abc","result_meta_xdr":"AAAA"}'),
    );
  vi.stubGlobal("fetch", fetchMock);

  await expect(fetchTransactionMeta("mainnet", "abc")).resolves.toBe("AAAA");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("no provider keeping a meta resolves to nothing, not an error", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(200, '{"hash":"abc"}')),
  );

  await expect(fetchTransactionMeta("mainnet", "abc")).resolves.toBeUndefined();
});

test("an unreachable provider is skipped rather than failing the lookup", async () => {
  const fetchMock = vi
    .fn()
    .mockRejectedValueOnce(new Error("network down"))
    .mockResolvedValueOnce(
      response(200, '{"hash":"abc","result_meta_xdr":"AAAA"}'),
    );
  vi.stubGlobal("fetch", fetchMock);

  await expect(fetchTransactionMeta("mainnet", "abc")).resolves.toBe("AAAA");
});

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

function answerWith(records: object[]) {
  const fetchMock = vi.fn(async (_url: unknown, _init?: unknown) =>
    response(200, JSON.stringify({ _embedded: { records } })),
  );
  vi.stubGlobal("fetch", fetchMock);
  return () => new URL(String(fetchMock.mock.calls[0][0]));
}

test("asks for the newest ledgers", async () => {
  const asked = answerWith([]);
  await fetchLatestLedgers("mainnet", 30);
  expect(Object.fromEntries(asked().searchParams)).toEqual({
    order: "desc",
    limit: "30",
  });
});

test("the oldest ledger tells where the history begins", async () => {
  const ledger = {
    hash: "a".repeat(64),
    closed_at: "2025-11-17T15:15:00Z",
    sequence: 59_891_761,
  };
  const asked = answerWith([ledger]);
  await expect(fetchOldestLedger("mainnet")).resolves.toEqual(ledger);
  expect(asked().searchParams.get("order")).toBe("asc");
  answerWith([]);
  await expect(fetchOldestLedger("mainnet")).rejects.toThrow("malformed");
});

test("asks for the price of an issued asset against XLM", async () => {
  const asked = answerWith([]);
  await fetchCandles(
    "mainnet",
    { code: "GOLDEN", issuer: ISSUER },
    { code: "XLM" },
    { start: 100, end: 900, step: 60 },
  );
  expect(asked().pathname).toBe("/trade_aggregations");
  expect(Object.fromEntries(asked().searchParams)).toEqual({
    base_asset_type: "credit_alphanum12",
    base_asset_code: "GOLDEN",
    base_asset_issuer: ISSUER,
    counter_asset_type: "native",
    resolution: "60",
    start_time: "100",
    end_time: "900",
    order: "asc",
    limit: "200",
  });
});

test("an asset that was never traded has no price, and that is no error", async () => {
  const period = { start: 100, end: 900, step: 60 };
  const asset = { code: "USDC", issuer: ISSUER };
  const answer = (status: number) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(status, JSON.stringify({ status }))),
    );
  answer(404);
  await expect(
    fetchCandles("mainnet", asset, { code: "XLM" }, period),
  ).resolves.toEqual([]);
  await expect(
    fetchTrades("mainnet", asset, { code: "XLM" }, 10),
  ).resolves.toEqual([]);
  answer(400);
  await expect(
    fetchCandles("mainnet", asset, { code: "XLM" }, period),
  ).rejects.toThrow("horizon 400");
});

test("the best sale is the largest offer, compared exactly", async () => {
  const asked = answerWith([
    { destination_amount: "9.9999999", path: [] },
    { destination_amount: "922337203685.4775807", path: [] },
    { destination_amount: "922337203685.4775806", path: [] },
  ]);
  const best = await fetchBestSale("mainnet", { code: "XLM" }, "5", {
    code: "USDC",
    issuer: ISSUER,
  });
  expect(best?.amount).toBe("922337203685.4775807");
  expect(asked().searchParams.get("source_asset_type")).toBe("native");
  expect(asked().searchParams.get("destination_assets")).toBe(`USDC:${ISSUER}`);
});

test.each([
  ["at once", [], ISSUER],
  ["through XLM", [{ asset_type: "native" }], undefined],
  [
    "through another token",
    [{ asset_issuer: "maker of EURC" }, { asset_type: "native" }],
    "maker of EURC",
  ],
])("a sale %s says whose token comes first", async (_, path, maker) => {
  answerWith([
    { destination_amount: "1", path: [{ asset_issuer: "of a worse sale" }] },
    { destination_amount: "2", path },
  ]);
  const best = await fetchBestSale("mainnet", { code: "XLM" }, "5", {
    code: "USDC",
    issuer: ISSUER,
  });
  expect(best).toEqual({ amount: "2", paidWithTokenOf: maker });
});

test("an asset that nobody buys has no sale", async () => {
  answerWith([]);
  await expect(
    fetchBestSale("mainnet", { code: "BAD", issuer: ISSUER }, "5", {
      code: "XLM",
    }),
  ).resolves.toBeNull();
});
