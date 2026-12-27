import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { BeforeHistoryError, NotFoundError } from "@/lib/horizon/client";
import {
  busiestContractsQuery,
  contractActivityQuery,
  createQueryClient,
  ERROR_BACKOFF_MS,
  latestOperationsQuery,
  nextHealthPollDelay,
  refreshEvery,
  txSorobanQuery,
  wasAskedLately,
} from "./queries";

const NOW = 1_756_000_000_000;

test("aims the poll at the expected detection moment", () => {
  const closedSec = (NOW - 2000) / 1000;

  expect(nextHealthPollDelay(closedSec, NOW)).toBe(5500);
});

test("bursts at the floor while a ledger is overdue", () => {
  const closedSec = (NOW - 12_000) / 1000;

  expect(nextHealthPollDelay(closedSec, NOW)).toBe(500);
});

test("clamps far-future and garbage inputs", () => {
  expect(nextHealthPollDelay((NOW + 60_000) / 1000, NOW)).toBe(8000);
  expect(nextHealthPollDelay(Number.NaN, NOW)).toBe(2500);
});

test("a trace fetched without the envelope is cached apart from one with it", () => {
  // the envelope is what lets a trace fall back to the authorization
  // entries when the meta has aged out of retention; a caller that has no
  // envelope must not answer for one that does
  const withEnvelope = txSorobanQuery("mainnet", "abc", {
    envelopeXdr: "AAAA",
  });
  const without = txSorobanQuery("mainnet", "abc");

  expect(withEnvelope.queryKey).not.toEqual(without.queryKey);
});

test("the same envelope reaches the same cache entry", () => {
  expect(
    txSorobanQuery("mainnet", "abc", { envelopeXdr: "AAAA" }).queryKey,
  ).toEqual(txSorobanQuery("mainnet", "abc", { envelopeXdr: "BBBB" }).queryKey);
});

test("a trace that can reach the archive is cached apart from one that cannot", () => {
  // the archive is the only source with diagnostic events for an old
  // transaction, so an answer found without it must not stand in for one
  expect(
    txSorobanQuery("mainnet", "abc", { ledger: 100 }).queryKey,
  ).not.toEqual(txSorobanQuery("mainnet", "abc").queryKey);
});

test("what could not be loaded is asked for again, a clear no is not", async () => {
  const queryClient = createQueryClient();
  const askAgainAfter = async (error: Error) => {
    const queryKey = [error.name, error.message];
    await queryClient
      .fetchQuery({ queryKey, queryFn: () => Promise.reject(error) })
      .catch(() => undefined);
    const query = queryClient.getQueryCache().find({ queryKey })!;
    const { refetchInterval } = queryClient.getDefaultOptions().queries!;
    return typeof refetchInterval === "function"
      ? refetchInterval(query)
      : refetchInterval;
  };
  expect(await askAgainAfter(new Error("no answer"))).toBe(ERROR_BACKOFF_MS);
  expect(await askAgainAfter(new NotFoundError("/tx"))).toBe(false);
  expect(await askAgainAfter(new BeforeHistoryError("/ledgers/1"))).toBe(false);
});

test("what moves is asked for at its pace, later after a failure, never while paused", async () => {
  const client = new QueryClient();
  await client.fetchQuery({ queryKey: ["fine"], queryFn: () => 1 });
  await client
    .fetchQuery({
      queryKey: ["broken"],
      queryFn: () => Promise.reject(new Error("no answer")),
      retry: false,
    })
    .catch(() => undefined);
  const [fine, broken] = ["fine", "broken"].map((key) =>
    client.getQueryCache().find({ queryKey: [key] })!,
  );

  expect(refreshEvery(300_000, false)(fine)).toBe(300_000);
  expect(refreshEvery(300_000, false)(broken)).toBe(ERROR_BACKOFF_MS);
  expect(refreshEvery(300_000, true)(fine)).toBe(false);
  expect(refreshEvery(300_000, true)(broken)).toBe(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("after a count that failed the index has its rest before it is asked again", async () => {
  vi.useFakeTimers();
  const ask = vi.fn(async () => new Response("{}", { status: 500 }));
  vi.stubGlobal("fetch", ask);
  const client = createQueryClient();
  const [ofStart, ofDay, ofWeek] = [
    () => client.fetchQuery(busiestContractsQuery("mainnet")),
    () => client.fetchQuery(contractActivityQuery("mainnet", "day")),
    () => client.fetchQuery(contractActivityQuery("mainnet", "week")),
  ].map((fetch) => () => expect(fetch()).rejects.toThrow("500"));

  await ofStart();
  await ofDay();
  expect(ask).toHaveBeenCalledTimes(2);

  const again = [ofStart(), ofDay()];
  await vi.advanceTimersByTimeAsync(4999);
  expect(ask).toHaveBeenCalledTimes(2);
  // each period is counted apart from the others
  await ofWeek();
  expect(ask).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all(again);
  expect(ask).toHaveBeenCalledTimes(5);
});

test("a count that could not be reached is asked for again at once", async () => {
  const ask = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", ask);
  const client = createQueryClient();
  for (const times of [1, 2]) {
    await expect(
      client.fetchQuery(contractActivityQuery("mainnet", "day")),
    ).rejects.toThrow("Failed to fetch");
    expect(ask).toHaveBeenCalledTimes(times);
  }
});

test("an answer and a failure both count as asked, for ten minutes", () => {
  const long = NOW - 5 * 3_600_000;
  const almost = NOW - 10 * 60_000 + 1;
  const asked = (dataUpdatedAt: number, errorUpdatedAt: number) =>
    wasAskedLately({ dataUpdatedAt, errorUpdatedAt }, NOW);

  expect(asked(long, 0)).toBe(false);
  expect(asked(almost, 0)).toBe(true);
  expect(asked(long, almost)).toBe(true);
  expect(asked(almost - 1, almost - 1)).toBe(false);
});

test("the latest transactions come newest first, each named after its first step", async () => {
  const [older, newer] = ["a".repeat(64), "b".repeat(64)];
  const step = (hash: string, token: string, type: string) => ({
    id: token,
    paging_token: token,
    transaction_hash: hash,
    type,
    source_account: "GADQ",
  });
  // horizon lists the last step of a transaction before its first one
  const records = [
    step(newer, "4", "payment"),
    step(newer, "3", "create_account"),
    step(older, "2", "manage_data"),
    step(older, "1", "set_options"),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ _embedded: { records } }))),
  );
  const { entries } = await new QueryClient().fetchQuery(
    latestOperationsQuery("testnet"),
  );
  expect(entries.map(({ hash }) => hash)).toEqual([newer, older]);
  expect(entries.map(({ operations }) => operations[0].type)).toEqual([
    "create_account",
    "set_options",
  ]);
});
