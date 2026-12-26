import { expect, test } from "vitest";
import {
  byKind,
  groupByTransaction,
  mixOf,
  presentEntry,
  sizeOf,
  type PresentedEntry,
} from "./history";
import type { OperationRecord } from "./horizon/client";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

function op(
  hash: string,
  token: string,
  overrides: Partial<OperationRecord> = {},
): OperationRecord {
  return {
    id: token,
    paging_token: token,
    transaction_hash: hash,
    type: "payment",
    source_account: "GADQ",
    ...overrides,
  };
}

test("operations of one transaction become one entry", () => {
  const entries = groupByTransaction([op(A, "3"), op(A, "2"), op(A, "1")]);

  expect(entries).toHaveLength(1);
  expect(entries[0].hash).toBe(A);
  expect(entries[0].operations).toHaveLength(3);
});

test("a transaction has one name, whichever way its list runs", () => {
  const steps = [
    op(A, "98", { type: "create_account" }),
    op(A, "99", { type: "payment" }),
    op(A, "100", { type: "set_options" }),
  ];
  for (const records of [steps, steps.toReversed()]) {
    const [entry] = groupByTransaction(records);
    expect(entry.operations.map(({ id }) => id)).toEqual(["98", "99", "100"]);
    expect(presentEntry(entry).op.label).toBe("Create account");
  }
});

test("the entry carries the token of its last operation", () => {
  const entries = groupByTransaction([op(A, "3"), op(A, "2")]);

  // the next page continues from where this group ended, not where it began
  expect(entries[0].lastToken).toBe("2");
});

test("a new hash starts a new entry", () => {
  const entries = groupByTransaction([
    op(A, "4"),
    op(B, "3"),
    op(B, "2"),
    op(C, "1"),
  ]);

  expect(entries.map((entry) => entry.hash)).toEqual([A, B, C]);
  expect(entries.map((entry) => entry.operations.length)).toEqual([1, 2, 1]);
});

test("a hash that comes back later is a separate entry, not a merge", () => {
  // the same transaction cannot reappear out of order, and merging distant
  // runs would silently reorder the page
  const entries = groupByTransaction([op(A, "3"), op(B, "2"), op(A, "1")]);

  expect(entries).toHaveLength(3);
});

test("a transaction at the edge of a page may go on beyond it", () => {
  const transaction = {
    hash: "",
    paging_token: "",
    successful: true,
    source_account: "GADQ",
    operation_count: 3,
    created_at: "2026-12-26T00:00:00Z",
    fee_charged: "300",
  };
  const isCutOf = (...records: OperationRecord[]) =>
    groupByTransaction(records).map(({ isCut = false }) => isCut);
  const part = (hash: string, token: string) =>
    op(hash, token, { transaction });

  expect(isCutOf(part(A, "9"), part(B, "6"), part(C, "3"))).toEqual([
    true,
    false, // its other steps did not involve the account of the list
    true,
  ]);
  expect(isCutOf(part(A, "3"), part(A, "2"), part(A, "1"))).toEqual([false]);
  expect(isCutOf(op(A, "3"))).toEqual([false]);
  expect(groupByTransaction([part(A, "9"), op(B, "6")]).map(sizeOf)).toEqual([
    3, 1,
  ]);
});

test("an empty page groups into nothing", () => {
  expect(groupByTransaction([])).toEqual([]);
});

test("an operation without a real transaction hash gets no entry", () => {
  const entries = groupByTransaction([
    op("gggg".repeat(16), "4"),
    op("ab\u202Ecd", "3"),
    op(A.toUpperCase(), "2"),
    op(B, "1"),
  ]);

  expect(entries.map((entry) => entry.hash)).toEqual([B]);
});

test("only an explicit no makes a transaction a failed one", () => {
  const failedOf = (overrides: Partial<OperationRecord>) =>
    presentEntry(groupByTransaction([op(A, "1", overrides)])[0]).failed;

  expect(failedOf({ transaction_successful: false })).toBe(true);
  expect(failedOf({ transaction_successful: true })).toBe(false);
  expect(failedOf({})).toBe(false);
});

const INVOKE = "HostFunctionTypeHostFunctionTypeInvokeContract";
// the symbols "mine", "work" and "claim" as contract values
const SYMBOLS: Record<string, string> = {
  mine: "AAAADwAAAARtaW5l",
  work: "AAAADwAAAAR3b3Jr",
  claim: "AAAADwAAAAVjbGFpbQAAAA==",
};

function rowsOf(
  records: Array<[type: string, failed?: boolean, called?: string]>,
): PresentedEntry[] {
  return groupByTransaction(
    records.map(([type, failed = false, called], index) =>
      op(index.toString(16).padStart(64, "0"), String(index), {
        type,
        transaction_successful: !failed,
        ...(called === undefined
          ? {}
          : {
              function: INVOKE,
              parameters: [
                { type: "Address", value: "" },
                { type: "Sym", value: SYMBOLS[called] },
              ],
            }),
      }),
    ),
  ).map(presentEntry);
}

test("kinds stand together, the most common first and failures last", () => {
  const rows = rowsOf([
    ["set_options"],
    ["payment", true],
    ["payment"],
    ["set_options", true],
    ["payment"],
  ]);

  expect(byKind(rows).map((row) => [row.op.label, row.failed])).toEqual([
    ["Payment", false],
    ["Payment", false],
    ["Payment", true],
    ["Set options", false],
    ["Set options", true],
  ]);
});

test("a mix takes one of each kind before a second of any", () => {
  const rows = rowsOf([
    ["payment"],
    ["payment"],
    ["payment"],
    ["set_options"],
    ["change_trust"],
    ["change_trust"],
  ]);

  expect(mixOf(rows, 5).map((row) => row.op.label)).toEqual([
    "Payment",
    "Trustline",
    "Set options",
    "Payment",
    "Trustline",
  ]);
  expect(mixOf(rows, 50)).toHaveLength(6);
});

test("where all are contract calls, their functions are the kinds", () => {
  const rows = rowsOf([
    ["invoke_host_function", false, "mine"],
    ["invoke_host_function", false, "mine"],
    ["invoke_host_function", false, "work"],
    ["invoke_host_function", false, "claim"],
  ]);

  expect(mixOf(rows, 3).map((row) => row.op.detail)).toEqual([
    "mine",
    "work",
    "claim",
  ]);
});

test("a mix of nothing is nothing", () => {
  expect(mixOf([], 8)).toEqual([]);
});
