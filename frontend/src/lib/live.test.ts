import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "./failover";
import type { LedgerRecord } from "./horizon/client";
import {
  averageCloseSeconds,
  mergeLedgers,
  mostTellingOf,
  shareOfRoom,
  shareOfSuccess,
  transactionRate,
  useLatestLedgers,
} from "./live";

const START = Date.parse("2026-08-23T19:30:00Z");

function ledger(
  sequence: number,
  overrides: Partial<LedgerRecord> = {},
): LedgerRecord {
  return {
    sequence,
    hash: "ab".repeat(32),
    // one every five seconds
    closed_at: new Date(START + sequence * 5000).toISOString(),
    successful_transaction_count: 40,
    failed_transaction_count: 10,
    operation_count: 60,
    protocol_version: 30,
    paging_token: String(sequence),
    ...overrides,
  };
}

const sequencesOf = (ledgers: LedgerRecord[]) =>
  ledgers.map(({ sequence }) => sequence);

test("merging keeps each ledger once, newest first, up to the cap", () => {
  // the stream can be ahead of the page that is still on its way
  const merged = mergeLedgers(
    [ledger(12), ledger(9)],
    [ledger(11), ledger(10), ledger(9), ledger(8)],
    4,
  );

  expect(sequencesOf(merged)).toEqual([12, 11, 10, 9]);
});

test("the average leaves out where a ledger is missing in the list", () => {
  expect(averageCloseSeconds([ledger(3), ledger(2), ledger(1)])).toBe(5);
  expect(
    averageCloseSeconds([
      ledger(203),
      ledger(202, { closed_at: ledger(202.8).closed_at }),
      // an hour asleep
      ledger(2),
      ledger(1),
    ]),
  ).toBe(3);
});

test("no two neighbours, no average", () => {
  expect(averageCloseSeconds([])).toBeUndefined();
  expect(averageCloseSeconds([ledger(1)])).toBeUndefined();
  expect(averageCloseSeconds([ledger(9), ledger(1)])).toBeUndefined();
  expect(transactionRate([ledger(9), ledger(1)])).toBeUndefined();
});

test("the rate counts failed transactions, and not those of the oldest", () => {
  const busy = { successful_transaction_count: 1000 };
  const usual = { count: "10.0", per: "second" };
  expect(transactionRate([ledger(3), ledger(2), ledger(1, busy)])).toEqual(
    usual,
  );
  expect(transactionRate([ledger(9), ledger(8), ledger(1, busy)])).toEqual(
    usual,
  );
});

test("a quiet network is counted by the minute", () => {
  const quiet = {
    successful_transaction_count: 1,
    failed_transaction_count: 0,
  };
  expect(transactionRate([ledger(2, quiet), ledger(1)])).toEqual({
    count: "12.0",
    per: "minute",
  });
});

test("the share of success counts transactions, not ledgers", () => {
  const large = {
    successful_transaction_count: 0,
    failed_transaction_count: 100,
  };
  expect(shareOfSuccess([ledger(1)])).toBe(0.8);
  expect(shareOfSuccess([ledger(2, large), ledger(1)])).toBeCloseTo(40 / 150);
  expect(shareOfSuccess([])).toBeUndefined();
  expect(
    shareOfSuccess([
      ledger(1, {
        successful_transaction_count: 0,
        failed_transaction_count: 0,
      }),
    ]),
  ).toBeUndefined();
});

const holds = (operations: number) => ({ tx_set_operation_count: operations });

test("the load compares all steps submitted with the room there was", () => {
  const room = { max_tx_set_size: 1000 };
  const two = [
    ledger(2, { ...holds(900), ...room }),
    ledger(1, { ...holds(100), ...room }),
  ];
  expect(shareOfRoom(two, 0)).toBe(0.5);
  // contract calls are counted with the rest, but take none of this room
  expect(shareOfRoom(two, 100)).toBe(0.4);
  expect(shareOfRoom(two, 600)).toBe(0);
  // the limit went down between two ledgers
  expect(
    shareOfRoom([ledger(1, { ...holds(900), max_tx_set_size: 100 })], 0),
  ).toBe(1);
  expect(shareOfRoom([ledger(1)], 0)).toBeUndefined();
});

test("the busiest recent ledger that loads fast tells the most", () => {
  expect(
    mostTellingOf([
      ledger(20, holds(399)), // not every provider has the newest yet
      ledger(19, holds(120)),
      ledger(18, holds(390)),
      ledger(17, holds(900)),
      ...[16, 15, 14].map((sequence) => ledger(sequence, holds(80))),
      ledger(13, holds(395)), // too long ago
    ]),
  ).toBe(18);
});

test("when all recent ones are large, the smallest of them has to do", () => {
  expect(
    mostTellingOf([
      ledger(20, holds(700)),
      ledger(19, holds(900)),
      ledger(18, holds(650)),
      ledger(17, holds(800)),
    ]),
  ).toBe(18);
});

test("on a quiet network no ledger says much", () => {
  expect(
    mostTellingOf([
      ledger(20, holds(90)),
      ledger(19, holds(0)),
      ledger(18, holds(3)),
      ledger(17, holds(7)),
    ]),
  ).toBeUndefined();
  expect(mostTellingOf([])).toBeUndefined();
});

class FakeStream {
  static CLOSED = 2;
  static all: FakeStream[] = [];
  static get last() {
    return FakeStream.all[FakeStream.all.length - 1];
  }
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeStream.all.push(this);
  }
  close() {
    this.readyState = FakeStream.CLOSED;
  }
  send(record: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(record) }));
  }
}

const read = vi.fn<(url: string) => Promise<Response>>();

function pageOf(...records: LedgerRecord[]) {
  return () =>
    Promise.resolve(Response.json({ _embedded: { records } }, { status: 200 }));
}

beforeEach(() => {
  FakeStream.all = [];
  read.mockReset();
  resetFailoverState();
  vi.stubGlobal("EventSource", FakeStream);
  vi.stubGlobal("fetch", read);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const follow = (isPaused = false) =>
  renderHook((paused: boolean) => useLatestLedgers("mainnet", 4, paused), {
    initialProps: isPaused,
  });

test("starts with a page and puts what the stream brings on top", async () => {
  read.mockImplementation(pageOf(ledger(2), ledger(1)));
  const { result } = follow();
  await waitFor(() =>
    expect(sequencesOf(result.current.ledgers)).toEqual([2, 1]),
  );

  FakeStream.last.send("byebye");
  FakeStream.last.send(ledger(3));

  expect(sequencesOf(result.current.ledgers)).toEqual([3, 2, 1]);
  expect(read).toHaveBeenCalledTimes(1);
});

test("reads the page again when the stream skipped a ledger", async () => {
  read.mockImplementationOnce(pageOf(ledger(2), ledger(1)));
  read.mockImplementationOnce(pageOf(ledger(5), ledger(4), ledger(3)));
  const { result } = follow();
  await waitFor(() => expect(result.current.ledgers).toHaveLength(2));

  FakeStream.last.send(ledger(5));

  await waitFor(() =>
    expect(sequencesOf(result.current.ledgers)).toEqual([5, 4, 3, 2]),
  );
});

test("goes on by reading pages when the stream is refused", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  read.mockImplementationOnce(pageOf(ledger(1)));
  read.mockImplementation(pageOf(ledger(4), ledger(3), ledger(2)));
  const { result } = follow();
  await waitFor(() => expect(result.current.ledgers).toHaveLength(1));

  FakeStream.last.close(); // what a browser does with a refused stream
  await act(() => vi.advanceTimersByTimeAsync(16_000));

  expect(sequencesOf(result.current.ledgers)).toEqual([4, 3, 2, 1]);
  expect(FakeStream.all).toHaveLength(2);
});

test("says when nobody answers, and forgets it once somebody does", async () => {
  read.mockRejectedValue(new TypeError("Failed to fetch"));
  const { result } = follow();
  await waitFor(() => expect(result.current.error).not.toBeNull());
  expect(result.current.ledgers).toEqual([]);

  read.mockImplementation(pageOf(ledger(7)));
  act(() => result.current.refetch());

  await waitFor(() => expect(result.current.ledgers).toHaveLength(1));
  expect(result.current.error).toBeNull();
});

test("a pause closes the stream, and going on catches up", async () => {
  read.mockImplementation(pageOf(ledger(2), ledger(1)));
  const { result, rerender } = follow();
  await waitFor(() => expect(result.current.ledgers).toHaveLength(2));

  rerender(true);
  expect(FakeStream.last.readyState).toBe(FakeStream.CLOSED);
  expect(sequencesOf(result.current.ledgers)).toEqual([2, 1]);

  read.mockImplementation(pageOf(ledger(9), ledger(8)));
  rerender(false);
  await waitFor(() =>
    expect(sequencesOf(result.current.ledgers)).toEqual([9, 8, 2, 1]),
  );
});
