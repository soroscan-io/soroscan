import { expect, test } from "vitest";
import {
  LedgerCloseMetaV0,
  OperationType,
  TransactionSet,
} from "@stellar/stellar-sdk/xdr";
import { UnreadableLedgerError } from "./applied";
import { closeOf, closes, onlyTransactionOf } from "./closes.fixture";
import { openLedger } from "./ledger";
import cases from "./ledgers.cases.json";
import { placeOfToken } from "@/lib/ledger-place";

test.each(cases)(
  "a ledger reads like Horizon tells it: $about",
  ({ ledger, transactions = [] }) => {
    const opened = openLedger(closes, ledger.sequence);

    expect(opened.record).toEqual({
      ...ledger,
      fees_paid: expect.any(String),
    });
    for (const { record, operations, effects } of transactions) {
      const found = opened.find(record.hash);
      expect(found?.record()).toEqual({
        envelope_xdr: expect.any(String),
        result_xdr: expect.any(String),
        fee_meta_xdr: expect.any(String),
        ...record,
      });
      expect(found?.operations()).toEqual(
        operations.map((operation) => ({
          paging_token: operation.id,
          transaction_hash: record.hash,
          transaction_successful: record.successful,
          created_at: record.created_at,
          transaction: {
            hash: record.hash,
            paging_token: record.paging_token,
            successful: record.successful,
            source_account: record.source_account,
            operation_count: record.operation_count,
            created_at: record.created_at,
            fee_charged: record.fee_charged,
          },
          ...operation,
        })),
      );
      expect(found?.effects()).toEqual(
        effects.map(({ operation, ...effect }) => ({
          id: expect.any(String),
          _links: { operation: { href: `/operations/${operation}` } },
          ...effect,
        })),
      );
    }
  },
);

test("the places in a ledger are those that Horizon counts by", () => {
  const all = cases.flatMap(({ ledger, transactions = [] }) =>
    transactions.map(({ record }) => ({ ledger: ledger.sequence, record })),
  );
  expect(
    all.map(({ record }) => placeOfToken(record.paging_token).place),
  ).toEqual(expect.arrayContaining([0, 1, 2, 3]));
  for (const { ledger, record } of all) {
    const { place } = placeOfToken(record.paging_token);
    expect(openLedger(closes, ledger).hashAt(place)).toBe(record.hash);
  }
});

test("there is nothing after the last place of a ledger", () => {
  const { hashAt } = openLedger(closes, 12761110);
  expect(hashAt(3)).toMatch(/^[0-9a-f]{64}$/);
  expect(hashAt(4)).toBeUndefined();
  expect(hashAt(-1)).toBeUndefined();
});

test("every kind of operation is among them", () => {
  const told = cases.flatMap(({ transactions = [] }) =>
    transactions.flatMap(({ operations }) =>
      operations.map(({ type }) => type.replaceAll("_", "")),
    ),
  );
  const kinds = Object.values(OperationType)
    .filter((kind) => kind instanceof OperationType)
    .map(({ name }) => name.toLowerCase());

  expect(kinds).toHaveLength(27);
  expect(new Set(told)).toEqual(new Set(kinds));
});

test("a fee bump is found by both hashes, and only by the whole of them", () => {
  const { find } = openLedger(closes, 65838796);
  const outer =
    "2e4f2b4dcc07938f0a71c03b69a36423a755d6f2bc63acdf048983dfdc83f3b0";
  const { innerHash = "" } = onlyTransactionOf(65838796);

  expect(innerHash).toMatch(/^[0-9a-f]{64}$/);
  expect(find(innerHash)?.record()).toMatchObject({
    hash: innerHash,
    envelope_xdr: find(outer)?.record().envelope_xdr,
  });
  expect(find(outer.slice(0, 63) + "1")).toBeUndefined();
  expect(find("")).toBeUndefined();
});

const DAMAGED = 12761110; // has four transactions

function withParts(parts: Partial<LedgerCloseMetaV0>): LedgerCloseMetaV0 {
  return new LedgerCloseMetaV0({
    ...(closeOf(DAMAGED) as LedgerCloseMetaV0),
    ...parts,
  });
}

function withEnvelopes(
  change: (txs: TransactionSet["txs"]) => TransactionSet["txs"],
): LedgerCloseMetaV0 {
  const { txSet } = closeOf(DAMAGED) as LedgerCloseMetaV0;
  return withParts({
    txSet: new TransactionSet({ ...txSet, txs: change(txSet.txs) }),
  });
}

test("a ledger whose parts do not belong together is refused", () => {
  const foreign = (closeOf(18962484) as LedgerCloseMetaV0).txSet.txs[0];
  const { txProcessing } = closeOf(DAMAGED);
  const [first, ...others] = txProcessing as LedgerCloseMetaV0["txProcessing"];

  expect(openLedger([withParts({})], DAMAGED).record.sequence).toBe(DAMAGED);
  for (const damaged of [
    withEnvelopes((txs) => txs.slice(1)),
    withEnvelopes((txs) => [...txs, foreign]),
    withEnvelopes((txs) => [foreign, ...txs.slice(1)]),
    withParts({ txProcessing: others }),
    withParts({ txProcessing: [others[0], ...others] }),
    withParts({ txProcessing: [first, first, ...others.slice(1)] }),
  ]) {
    expect(() => openLedger([damaged], DAMAGED)).toThrow(UnreadableLedgerError);
  }
});

test("a file with another ledger is refused", () => {
  expect(() => openLedger([closeOf(DAMAGED)], DAMAGED + 1)).toThrow(
    UnreadableLedgerError,
  );
});
