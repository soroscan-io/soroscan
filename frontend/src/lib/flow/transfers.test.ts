import { expect, test } from "vitest";
import type { OperationRecord } from "@/lib/horizon/client";
import { mergedStroops, transfersOf } from "./transfers";

const ALICE = "GAUARSA42RVRSJFA5LXOV5CH73IAANJEQ3NJA2HQADEWNTGSOUZSPNJU";
const BOB = "GBMMAWUPPIHKZ4HXUT6ISDP6YBKSB54LMR7JUSBYTZYD3Q4GGNHHJOJB";
const POOL = "CA54J4MA5DYDNJOLGJK4KNVCSYQANW3VMS3AQBZDHPQMB7MX5QPXG4C5";
const ISSUER = "GBDVX4VELCDSQ54KQJYTNHXAHFLBCA77ZY2USQBM4CSHTTV7DME7KALE";

const base = {
  id: "284302388042174465",
  paging_token: "284302388042174465",
  transaction_hash: "ab".repeat(32),
  source_account: ALICE,
  created_at: "2026-12-26T05:29:53Z",
};
const kale = {
  asset_type: "credit_alphanum4",
  asset_code: "KALE",
  asset_issuer: ISSUER,
};
const KALE = `KALE-${ISSUER}`;

// [from, to, what was sent, what arrived]
function read(op: Partial<OperationRecord>, merged?: bigint) {
  return transfersOf({ ...base, type: "", ...op }, merged).map(
    ({ from, to, sent, received }) => [
      from,
      to,
      `${sent.stroops} ${sent.asset}`,
      `${received.stroops} ${received.asset}`,
    ],
  );
}

test("a payment moves one asset", () => {
  expect(
    read({
      type: "payment",
      asset_type: "native",
      from: ALICE,
      to: BOB,
      amount: "0.0001000",
    }),
  ).toEqual([[ALICE, BOB, "1000 XLM", "1000 XLM"]]);
});

test("a converting payment sends one asset and delivers another", () => {
  expect(
    read({
      type: "path_payment_strict_send",
      from: ALICE,
      to: BOB,
      ...kale,
      amount: "265.1818780",
      source_asset_type: "native",
      source_amount: "0.1300000",
    }),
  ).toEqual([[ALICE, BOB, "1300000 XLM", `2651818780 ${KALE}`]]);
});

test("opening and closing an account moves XLM", () => {
  expect(
    read({
      type: "create_account",
      funder: ALICE,
      account: BOB,
      starting_balance: "1.0100000",
    }),
  ).toEqual([[ALICE, BOB, "10100000 XLM", "10100000 XLM"]]);
  const merge = { type: "account_merge", account: ALICE, into: BOB };
  expect(read(merge, 14989800n)).toEqual([
    [ALICE, BOB, "14989800 XLM", "14989800 XLM"],
  ]);
  expect(read(merge)).toEqual([]);
  expect(read(merge, 0n)).toEqual([]);
});

test("a contract call can move several assets at once", () => {
  expect(
    read({
      type: "invoke_host_function",
      asset_balance_changes: [
        { type: "transfer", from: ALICE, to: POOL, amount: "2.0", ...kale },
        { type: "mint", to: BOB, amount: "0.5", ...kale },
        { type: "burn", from: BOB, amount: "0.1", ...kale },
        { type: "clawback", from: BOB, amount: "0.2", ...kale },
      ],
    }).map(([from, to, sent]) => [from, to, sent]),
  ).toEqual([
    [ALICE, POOL, `20000000 ${KALE}`],
    [ISSUER, BOB, `5000000 ${KALE}`],
    [BOB, ISSUER, `1000000 ${KALE}`],
    [BOB, ISSUER, `2000000 ${KALE}`],
  ]);
});

test.each([
  ["no amount", { type: "payment", from: ALICE, to: BOB, ...kale }],
  [
    "zero",
    { type: "payment", from: ALICE, to: BOB, ...kale, amount: "0.0000000" },
  ],
  [
    "a broken address",
    { type: "payment", from: ALICE, to: "GABC", ...kale, amount: "1.0" },
  ],
  [
    "an asset without issuer",
    {
      type: "payment",
      from: ALICE,
      to: BOB,
      asset_type: "credit_alphanum4",
      asset_code: "KALE",
      amount: "1.0",
    },
  ],
  ["another kind of operation", { type: "manage_data" }],
])("%s is not a transfer", (_, op) => {
  expect(read(op)).toEqual([]);
});

test("the result of a transaction tells what a closed account held", () => {
  const success = {
    fee_charged: "100",
    result: {
      tx_success: [
        { op_inner: { payment: "success" } },
        { op_inner: { account_merge: { success: "14989800" } } },
      ],
    },
  };
  const second = "284302388041949186";
  expect(mergedStroops(success, second)).toBe(14989800n);
  expect(
    mergedStroops(
      {
        result: {
          tx_fee_bump_inner_success: { transaction_hash: "", result: success },
        },
      },
      second,
    ),
  ).toBe(14989800n);
  expect(mergedStroops(success, "284302388041949185")).toBeUndefined();
  expect(mergedStroops(undefined, second)).toBeUndefined();
});
