import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { batch } from "./archive/ledgers.fixture";
import { resetFailoverState } from "./failover";
import {
  firstEntryQuery,
  historyStartQuery,
  lastSignQuery,
} from "./history-queries";
import { lakeObjectKey } from "./ledger-lake";

const ME = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
// closed its account in the only transaction of this ledger
const CLOSED = "GBEHQ5EQJCTCK3GHWTHIEG4HUVCWF6ZJVI372TNICQPCI5UKKHH6VD32";
const CLOSING = 18_962_484;

const OLDEST = 60_000_000;
const NEWEST = 60_100_000;

/** When a ledger closed, in a world where one does every five seconds. */
const closeOf = (ledger: number, more = 0) =>
  new Date(
    Date.parse("2026-01-01T00:00:00Z") + (ledger - OLDEST) * 5_000 + more,
  ).toISOString();

const client = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Answers by the path that is asked for, and keeps what was asked. */
function live(answerTo: (url: URL) => object | undefined): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    if (url.href.endsWith(lakeObjectKey(CLOSING))) {
      return new Response(batch.slice().buffer);
    }
    const answer = answerTo(url);
    return answer === undefined
      ? new Response("{}", { status: 503 })
      : Response.json(answer);
  });
  return asked;
}

const page = (...records: object[]) => ({ _embedded: { records } });
const ledgerOf = (sequence: number) => ({
  sequence,
  hash: "0d".repeat(32),
  closed_at: closeOf(sequence),
});

/** Horizon with the ledgers from the oldest to the newest. */
const ledgers = ({ pathname, searchParams }: URL) => {
  const [, , sequence] = pathname.split("/");
  return sequence === undefined
    ? page(ledgerOf(searchParams.get("order") === "asc" ? OLDEST : NEWEST))
    : ledgerOf(Number(sequence));
};

const startAt = (to: string) =>
  client().fetchQuery(historyStartQuery("mainnet", to));

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("days that are not over yet begin with the newest", async () => {
  live(ledgers);
  await expect(startAt(closeOf(NEWEST))).resolves.toEqual({});
  await expect(startAt(closeOf(NEWEST, 60_000))).resolves.toEqual({});
});

test("only the index knows the days before the history of Horizon", async () => {
  live(ledgers);
  await expect(startAt(closeOf(OLDEST, -1))).resolves.toEqual({
    cursor: `${OLDEST}-0`,
  });
});

test("other days begin above the last ledger that had closed by then", async () => {
  live(ledgers);
  const below = (ledger: number) => ({
    cursor: String(BigInt(ledger) * 2n ** 32n),
  });
  await expect(startAt(closeOf(60_050_000))).resolves.toEqual(
    below(60_050_001),
  );
  await expect(startAt(closeOf(60_050_000, 4_999))).resolves.toEqual(
    below(60_050_001),
  );
  await expect(startAt(closeOf(60_050_000, -1))).resolves.toEqual(
    below(60_050_000),
  );
  await expect(startAt(closeOf(OLDEST))).resolves.toEqual(below(OLDEST + 1));
  await expect(startAt(closeOf(NEWEST, -1))).resolves.toEqual(below(NEWEST));
});

test("nobody knows where days begin without the newest ledger", async () => {
  live(({ searchParams }) =>
    page(searchParams.get("order") === "asc" ? ledgerOf(OLDEST) : {}),
  );
  await expect(startAt(closeOf(60_050_000))).rejects.toThrow("newest ledger");
});

const lastSign = (address: string, kind: string) => {
  const asked = live(({ pathname }) =>
    pathname === `/accounts/${address}/transactions`
      ? {
          transactions: [
            {
              ledger: CLOSING,
              place: 0,
              closed_at: "2018-07-17T00:00:04Z",
              succeeded: true,
              kind,
              operations: 2,
              source: address,
            },
          ],
          left_out: 0,
          first_ledger: 2,
          last_ledger: 66_239_999,
        }
      : undefined,
  );
  return {
    asked,
    sign: client().fetchQuery(lastSignQuery("mainnet", address)),
  };
};

test("a closing among other operations is found in the archive", async () => {
  const { sign } = lastSign(CLOSED, "change_trust");
  await expect(sign).resolves.toEqual({
    at: "2018-07-17T00:00:04Z",
    isClosing: true,
  });
});

test("the closing of another account is not taken for the own one", async () => {
  const { asked, sign } = lastSign(ME, "change_trust");
  await expect(sign).resolves.toEqual({
    at: "2018-07-17T00:00:04Z",
    isClosing: false,
  });
  expect(asked).toHaveLength(2);
});

test("what was not said about an account is no sign of it", async () => {
  live(() => undefined);
  await expect(
    client().fetchQuery(lastSignQuery("mainnet", ME)),
  ).rejects.toThrow();
});

const operation = (id: number, hash: string) => ({
  id: String(id),
  paging_token: String(id),
  transaction_hash: hash.repeat(32),
  type: "payment",
  source_account: ME,
  created_at: closeOf(NEWEST),
});

test("the first transaction is the one with the oldest operations", async () => {
  live(() => page(operation(1, "ab"), operation(2, "ab"), operation(3, "cd")));
  const first = await client().fetchQuery(firstEntryQuery("mainnet", ME));
  expect(first?.hash).toBe("ab".repeat(32));
  expect(first?.operations).toHaveLength(2);

  live(() => page());
  await expect(
    client().fetchQuery(firstEntryQuery("mainnet", ME)),
  ).resolves.toBeNull();
});
