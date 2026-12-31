import { expect, test } from "vitest";
import { closes } from "./closes.fixture";
import { openLedger } from "./ledger";
import cases from "./ledgers.cases.json";
import { readListed } from "./listed";
import { movementsFor } from "@/lib/balance-changes";
import type { OperationRecord } from "@/lib/horizon/client";

const NOBODY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/** Reads a genuine transaction again from what a list has of it. */
function listed(ledger: number, hash: string, account: string) {
  const found = openLedger(closes, ledger).find(hash);
  if (found === undefined) {
    throw new Error(`no transaction ${hash} in ${ledger}`);
  }
  return readListed(found.record(), account);
}

// of these only the meta tells how much they moved
const UNTOLD = new Set([
  "claim_claimable_balance",
  "clawback_claimable_balance",
  "liquidity_pool_deposit",
  "liquidity_pool_withdraw",
  "invoke_host_function",
]);

test.each(cases)(
  "what a transaction moved can be read from its end: $about",
  ({ ledger, transactions = [] }) => {
    for (const { record, operations, effects } of transactions) {
      const all = effects.map(({ operation, ...effect }) => ({
        id: "",
        ...effect,
        _links: { operation: { href: `/operations/${operation}` } },
      }));
      const accounts = [...operations, ...effects].flatMap((one) =>
        "source_account" in one ? one.source_account : one.account,
      );
      for (const account of new Set(accounts)) {
        const { moved, isUntold } = listed(
          ledger.sequence,
          record.hash,
          account,
        );
        if (isUntold) {
          expect(operations.some(({ type }) => UNTOLD.has(type))).toBe(true);
        } else {
          expect(moved).toEqual(movementsFor(all, account));
        }
      }
    }
  },
);

test.each(cases)(
  "the operations lack only what the meta tells: $about",
  ({ ledger, transactions = [] }) => {
    for (const { record, operations } of transactions) {
      const read = listed(ledger.sequence, record.hash, NOBODY);
      expect(read.operations).toEqual(
        operations.map((operation: Partial<OperationRecord>) => ({
          ...operation,
          paging_token: operation.id,
          transaction_hash: record.hash,
          transaction_successful: record.successful,
          created_at: record.created_at,
          asset_balance_changes: undefined,
          reserves_deposited: undefined,
          reserves_received: undefined,
        })),
      );
      expect(read.moved).toEqual([]);
    }
  },
);
