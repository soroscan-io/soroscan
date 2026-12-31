import { StrKey } from "@stellar/stellar-sdk/base";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HistoryRow } from "./account-history";
import { movementsOf } from "./balance-changes";
import { resetFailoverState } from "./failover";
import { sizeOf } from "./history";
import {
  BeforeHistoryError,
  type OperationRecord,
  type TxRecord,
} from "./horizon/client";
import {
  isOlder,
  placeText,
  tokenOfPlace,
  type LedgerPlace,
} from "./ledger-place";
import { fetchRecent, readRecent } from "./recent-history";
import { calling, encoded, paying } from "./transaction.fixture";

const accountOf = (seed: number) =>
  StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(seed));
const [ME, FRIEND, OTHER, PAYER] = [1, 2, 3, 4].map(accountOf);
const CONTRACT = StrKey.encodeContract(new Uint8Array(32).fill(9));

const CLOSED = "2026-12-30T00:00:00Z";

/** Whole XLM that one account sends to another. */
type Payment = [from: string, to: string, amount: number];

/** A transaction of payments, or of a call of a contract that makes them. */
interface Made extends LedgerPlace {
  sender: string;
  payer?: string;
  hasFailed?: boolean;
  isCall?: boolean;
  payments: Payment[];
}

const hashOf = (made: Made) =>
  BigInt(tokenOfPlace(made)).toString(16).padStart(64, "0");

function transactionOf(made: Made): TxRecord {
  const { sender, payments, isCall } = made;
  const holders = payments.flatMap(([from, to]) => [from, to]);
  const steps = isCall
    ? [calling(sender, CONTRACT, "pay", holders)]
    : payments.map(([from, to, amount]) => paying(from, to, String(amount)));
  return {
    hash: hashOf(made),
    paging_token: tokenOfPlace(made),
    successful: !made.hasFailed,
    source_account: sender,
    operation_count: steps.length,
    created_at: CLOSED,
    fee_charged: "100",
    ...encoded(steps, made),
  };
}

/** The operations in which an account takes part, the last one first. */
function operationsOf(account: string, made: Made): OperationRecord[] {
  const { sender, payments, isCall, hasFailed } = made;
  const asRecord = (rest: Partial<OperationRecord>, index: number) => {
    const id = String(BigInt(tokenOfPlace(made)) + BigInt(index + 1));
    return {
      id,
      paging_token: id,
      transaction_hash: hashOf(made),
      transaction_successful: !hasFailed,
      created_at: CLOSED,
      source_account: sender,
      type: "payment",
      ...rest,
    };
  };
  const xlm = { asset_type: "native" };
  if (isCall) {
    const changes = payments.map(([from, to, amount]) => ({
      type: "transfer",
      from,
      to,
      amount: `${amount}.0000000`,
      ...xlm,
    }));
    const isIn = [sender, ...payments.flat()].includes(account);
    const type = "invoke_host_function";
    return isIn ? [asRecord({ type, asset_balance_changes: changes }, 0)] : [];
  }
  return payments
    .map(([from, to, amount], index) =>
      asRecord(
        { source_account: from, from, to, amount: `${amount}.0000000`, ...xlm },
        index,
      ),
    )
    .filter(({ from, to }) => from === account || to === account)
    .toReversed();
}

/** The two lists that Horizon has of an account, each with its newest. */
function listsOf(account: string, all: Made[], limit = 40) {
  const newest = all.toSorted((a, b) => (isOlder(a, b) ? 1 : -1));
  return {
    transactions: newest.map(transactionOf).slice(0, 20),
    operations: newest
      .flatMap((made) => operationsOf(account, made))
      .slice(0, limit),
  };
}

async function read(all: Made[], limit?: number) {
  const { transactions, operations } = listsOf(ME, all, limit);
  return readRecent(ME, transactions, operations);
}

/** How many XLM a row brought the account, as far as it says so. */
function broughtBy({ entry }: HistoryRow): number | "open to see" {
  if (entry?.isUntold) {
    return "open to see";
  }
  const moved = entry?.moved ?? movementsOf(entry?.operations ?? [], ME);
  return Number(moved?.at(0)?.stroops ?? 0n) / 1e7;
}

const inShort = (row: HistoryRow) => [
  placeText(row.place),
  broughtBy(row),
  row.entry && sizeOf(row.entry),
];

const sent = (
  ledger: number,
  place: number,
  payments: Payment[],
  more: Partial<Made> = {},
): Made => ({ ledger, place, sender: ME, payments, ...more });

const many = (count: number, payment: Payment) =>
  Array.from({ length: count }, () => payment);

test("a row has the fee and the size of its transaction, and what it did for the account", async () => {
  const { rows, downTo } = await read([
    sent(9, 0, [
      [FRIEND, OTHER, 5],
      [ME, OTHER, 2],
    ]),
    // two in one ledger
    sent(8, 1, [[FRIEND, ME, 3]], { sender: FRIEND }),
    sent(8, 0, [[ME, FRIEND, 1]]),
  ]);

  expect(rows.map(inShort)).toEqual([
    ["9-0", -2, 2],
    ["8-1", 3, 1],
    ["8-0", -1, 1],
  ]);
  const [{ at, entry }] = rows;
  expect(at).toBe(CLOSED);
  expect(entry?.operations.map(({ to }) => to)).toEqual([OTHER]);
  expect(entry?.operations[0].transaction?.fee_charged).toBe("100");
  expect(downTo).toBeUndefined();
});

test("what an account only sent or paid for is read from what was signed", async () => {
  const { rows } = await read([
    sent(9, 0, many(100, [FRIEND, OTHER, 5])),
    sent(8, 0, [[FRIEND, OTHER, 5]], { sender: FRIEND, payer: ME }),
    sent(7, 0, [[FRIEND, OTHER, 5]], {
      sender: FRIEND,
      payer: ME,
      hasFailed: true,
    }),
    sent(6, 0, [[FRIEND, OTHER, 5]], {
      sender: FRIEND,
      payer: ME,
      isCall: true,
    }),
  ]);

  expect(rows.map(inShort)).toEqual([
    ["9-0", 0, 100],
    ["8-0", 0, 1],
    ["7-0", 0, 1],
    ["6-0", 0, 1],
  ]);
  const [first] = rows.map(({ entry }) => entry?.operations[0]);
  expect(first).toMatchObject({
    type: "payment",
    source_account: FRIEND,
    to: OTHER,
    amount: "5.0000000",
    transaction: { fee_charged: "100" },
  });
  expect(
    rows.map(({ entry }) => entry?.operations[0].transaction_successful),
  ).toEqual([true, true, false, true]);
});

test("what the list of operations does not reach is read whole", async () => {
  const all = [
    sent(9, 0, many(39, [ME, FRIEND, 1])),
    sent(8, 0, [
      [FRIEND, OTHER, 7],
      [ME, FRIEND, 2],
      [ME, FRIEND, 3],
    ]),
    sent(7, 0, [[OTHER, ME, 4]], { sender: OTHER }),
    sent(6, 0, [[OTHER, ME, 4]], { sender: OTHER, isCall: true }),
  ];
  const { rows } = await read(all);

  // the list ends within the second one
  expect(listsOf(ME, all).operations.at(-1)?.amount).toBe("3.0000000");
  expect(rows.map(inShort)).toEqual([
    ["9-0", -39, 39],
    ["8-0", -5, 3],
    ["7-0", 4, 1],
    ["6-0", "open to see", 1],
  ]);
  // told by the first operation that is about the account
  expect(rows[1].entry?.operations.map(({ amount }) => amount)).toEqual([
    "2.0000000",
    "3.0000000",
  ]);
});

test("a full list that ends with a transaction has all of it", async () => {
  const all = Array.from({ length: 20 }, (_, index) =>
    sent(100 + index, 0, many(2, [ME, FRIEND, 1])),
  );
  const { rows } = await read(all);
  expect(rows).toHaveLength(20);
  expect(rows.filter(({ entry }) => entry?.moved !== undefined)).toEqual([]);
});

test("a full list of transactions tells of nothing below its last one", async () => {
  const all = Array.from({ length: 21 }, (_, index) =>
    sent(100 + index, 3, [[ME, FRIEND, 1]]),
  );
  expect((await read(all)).downTo).toEqual({ ledger: 101, place: 3 });
  expect((await read(all.slice(2))).downTo).toBeUndefined();
});

test("a row stands without its operations, whatever they were", async () => {
  const all = [
    sent(9, 0, [[ME, FRIEND, 5]]),
    sent(8, 0, [[FRIEND, ME, 5]], { isCall: true }),
    sent(7, 0, [[ME, FRIEND, 5]], { isCall: true, hasFailed: true }),
  ];
  const { rows } = await read(all, 0);
  expect(rows.map(inShort)).toEqual([
    ["9-0", -5, 1],
    ["8-0", "open to see", 1],
    ["7-0", 0, 1],
  ]);
});

test("one that is written in an unknown way still has its row", async () => {
  const { transactions } = listsOf(ME, [
    sent(9, 0, [[ME, FRIEND, 5]]),
    sent(8, 0, [[ME, FRIEND, 6]]),
  ]);
  const [first, second] = transactions;
  const { rows } = await readRecent(ME, [
    { ...first, envelope_xdr: "AAAAZA==" },
    second,
  ]);
  expect(rows.map(inShort)).toEqual([
    ["9-0", "open to see", 1],
    ["8-0", -6, 1],
  ]);
  expect(rows[0].entry?.operations).toMatchObject([
    { type: "transaction", source_account: ME, created_at: CLOSED },
  ]);
});

test("what has no hash or no number of Horizon is not worth a row", async () => {
  const { transactions } = listsOf(ME, [sent(9, 0, [[ME, FRIEND, 5]])]);
  for (const part of [{ hash: "../x" }, { paging_token: "now" }]) {
    const { rows } = await readRecent(ME, [{ ...transactions[0], ...part }]);
    expect(rows).toEqual([]);
  }
});

/** Gives the same numbers in every run. */
function numbersFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

/** A page of all kinds, most of them small, and what each one moved. */
function make(seed: number): Made[] {
  const below = numbersFrom(seed + 1);
  const anybody = () => [ME, FRIEND, OTHER][below(3)];
  return Array.from({ length: 1 + below(20) }, (_, index) => {
    const isCall = below(5) === 0;
    const isPaidFor = below(4) === 0;
    const count = isCall || below(3) > 0 ? 1 : 1 + below(60);
    return {
      ledger: 100 + Math.floor(index / 3),
      place: index % 3,
      sender: isPaidFor ? FRIEND : ME,
      payer: isPaidFor ? (below(2) ? ME : PAYER) : undefined,
      hasFailed: below(4) === 0,
      isCall,
      payments: Array.from({ length: count }, () => {
        const from = anybody();
        const to = [ME, FRIEND, OTHER, PAYER].filter((one) => one !== from);
        return [from, to[below(3)], 1 + below(1_000)];
      }),
    };
  });
}

/** What a transaction brought the account, from how it was made. */
const broughtTo = (account: string, { payments, hasFailed }: Made) =>
  hasFailed
    ? 0
    : payments.reduce(
        (sum, [from, to, amount]) =>
          sum + (to === account ? amount : 0) - (from === account ? amount : 0),
        0,
      );

test("no row tells a wrong amount, however much of the list there is", async () => {
  for (let seed = 0; seed < 60; seed++) {
    const all = make(seed);
    const { transactions, operations } = listsOf(ME, all);
    const last = Math.max(...all.map(({ ledger }) => ledger));
    // a server that is a ledger behind can answer for the operations
    const before = all.filter(({ ledger }) => ledger < last);
    for (const list of [operations, listsOf(ME, before).operations, []]) {
      const { rows } = await readRecent(ME, transactions, list);
      expect(rows).toHaveLength(all.length);
      for (const row of rows) {
        const made = all.find((one) => placeText(one) === placeText(row.place));
        const { payments = [], isCall, sender } = made ?? {};
        const brought = broughtBy(row);
        if (brought === "open to see") {
          expect(isCall && [sender, ...payments.flat()]).toContain(ME);
        } else {
          expect(brought).toBe(made && broughtTo(ME, made));
        }
      }
    }
  }
});

/** Horizon with these lists, or the status of each that it refuses. */
function answer(
  part: Record<"transactions" | "operations", object[] | number>,
) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: unknown) => {
    const { pathname, search } = new URL(String(input));
    asked.push(pathname.split("/").at(-1) + search);
    const list = part[pathname.split("/").at(-1) as keyof typeof part];
    return typeof list === "number"
      ? new Response("{}", { status: list })
      : Response.json({ _embedded: { records: list } });
  });
  return asked;
}

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const fetchPage = (cursor?: string) => fetchRecent("testnet", ME, cursor);

test("both lists are asked for from the same place on", async () => {
  const asked = answer({ transactions: [], operations: [] });
  await fetchPage();
  await fetchPage("4096");
  const common = "order=desc&include_failed=true".split("&");
  const read = (query: string) => {
    const [list, params] = query.split("?");
    return [list, ...params.split("&").filter((one) => !common.includes(one))];
  };
  expect(asked.map(read)).toEqual([
    ["transactions", "limit=20"],
    ["operations", "limit=40"],
    ["transactions", "limit=20", "cursor=4096"],
    ["operations", "limit=40", "cursor=4096"],
  ]);
  expect(asked.every((one) => common.every((part) => one.includes(part)))).toBe(
    true,
  );
});

test("only the transactions have to be there", async () => {
  const { transactions, operations } = listsOf(ME, [
    sent(9, 0, [[ME, FRIEND, 5]]),
  ]);
  answer({ transactions, operations: 503 });
  const { rows } = await fetchPage();
  expect(rows.map(inShort)).toEqual([["9-0", -5, 1]]);

  answer({ transactions: 503, operations });
  await expect(fetchPage()).rejects.toThrow("503");
});

test("an account that Horizon does not know has nothing, and nothing is before its history", async () => {
  answer({ transactions: 404, operations: 404 });
  await expect(fetchPage()).resolves.toEqual({ rows: [] });
  answer({ transactions: 410, operations: 410 });
  await expect(fetchPage("4096")).rejects.toBeInstanceOf(BeforeHistoryError);
});
