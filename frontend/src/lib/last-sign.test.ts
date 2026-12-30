import { expect, test, vi } from "vitest";
import type { PastTransaction } from "./indexer/client";
import { findLastSign, lastSignOf } from "./last-sign";

const ME = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const YOU = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";

/** The day of the month tells them apart. */
const past = (
  day: number,
  overrides: Partial<PastTransaction> = {},
): PastTransaction => ({
  ledger: 38_000_000 + day,
  place: 0,
  closedAt: `2021-10-${day}T12:00:00Z`,
  succeeded: true,
  kind: "payment",
  operations: 1,
  source: ME,
  other: YOU,
  ...overrides,
});

const merge = (day: number, overrides: Partial<PastTransaction> = {}) =>
  past(day, { kind: "account_merge", ...overrides });
const on = (day: number, isClosing: boolean) => ({
  at: `2021-10-${day}T12:00:00Z`,
  isClosing,
});

/** Only the transactions of these days hold the closing. */
function open(...days: number[]) {
  return vi.fn(async ({ ledger }: PastTransaction) =>
    days.includes(ledger - 38_000_000),
  );
}

test("a merge of the account closed it", async () => {
  const look = open();
  await expect(findLastSign(ME, [merge(18), past(17)], look)).resolves.toEqual(
    on(18, true),
  );
  expect(look).not.toHaveBeenCalled();
});

test("a merge into the account did not", async () => {
  const into = merge(18, { source: YOU, other: ME });
  await expect(findLastSign(ME, [into, merge(17)], open())).resolves.toEqual(
    on(18, false),
  );
});

test("a merge can stand behind another operation", async () => {
  const last = past(20, { kind: "change_trust", operations: 2 });
  await expect(findLastSign(ME, [last], open(20))).resolves.toEqual(
    on(20, true),
  );
  await expect(findLastSign(ME, [last], open())).resolves.toEqual(
    on(20, false),
  );
});

test("a try after the closing does not hide it", async () => {
  const late = past(21, { succeeded: false });
  await expect(findLastSign(ME, [late, merge(20)], open())).resolves.toEqual(
    on(20, true),
  );
});

test("neither does what others do with the mere address", async () => {
  const gift = { source: YOU, other: ME, kind: "create_claimable_balance" };
  const late = [past(23, gift), past(22, { ...gift, operations: 100 })];
  await expect(findLastSign(ME, [...late, merge(20)], open())).resolves.toEqual(
    on(20, true),
  );
});

const OWN = { token: `USD-${ME}`, amount: "5" };
const OTHER = { token: `USD-${YOU}`, amount: "5" };

test("neither does a token that went back to its issuer", async () => {
  const back = { source: YOU, other: ME };
  const late = [
    past(23, { ...back, sent: OWN }),
    past(22, { ...back, kind: "path_payment", sent: OTHER, received: OWN }),
    past(21, { ...back, kind: "change_trust", sent: OWN }),
  ];
  await expect(findLastSign(ME, [...late, merge(20)], open())).resolves.toEqual(
    on(20, true),
  );
});

test("the closing of an earlier life is not taken for the last one", async () => {
  const toMe = { source: YOU, other: ME };
  for (const sign of [
    past(20),
    past(20, toMe),
    past(20, { ...toMe, sent: OTHER }),
    past(20, { ...toMe, kind: "path_payment", sent: OWN, received: OTHER }),
    past(20, { ...toMe, kind: "create_account" }),
    past(20, { ...toMe, kind: "set_trust_line_flags", sent: OTHER }),
  ]) {
    await expect(findLastSign(ME, [sign, merge(12)], open())).resolves.toEqual(
      on(20, false),
    );
  }
});

test("a ledger that cannot be read leaves open when it was closed", async () => {
  const last = past(20, { source: YOU, other: undefined, operations: 2 });
  const fail = () => Promise.reject(new Error("no answer"));
  await expect(findLastSign(ME, [last, merge(12)], fail)).resolves.toEqual(
    on(20, false),
  );
});

test("only a few ledgers are read, and then it stays open", async () => {
  const crowd = [28, 27, 26, 25].map((day) =>
    past(day, { source: YOU, other: undefined, operations: 100 }),
  );
  const look = open(25);
  await expect(findLastSign(ME, [...crowd, merge(12)], look)).resolves.toEqual(
    on(28, false),
  );
  expect(look).toHaveBeenCalledTimes(3);
});

test("an address without any transaction has no last one", async () => {
  await expect(findLastSign(ME, [], open())).resolves.toBeNull();
});

const payment = (day: number) => ({
  id: String(day),
  at: `2021-10-${day}T12:00:00Z`,
});

test("the last merge closed an account, whatever was paid to it since", () => {
  expect(
    lastSignOf({ merge: payment(12), first: payment(28) }, on(28, false)),
  ).toEqual(on(12, true));
  expect(lastSignOf({ first: payment(28) }, on(12, true))).toEqual(
    on(12, true),
  );
});

test("without a merge the newest sign says when it was last seen", () => {
  expect(lastSignOf({ first: payment(28) }, on(20, false))).toEqual(
    on(28, false),
  );
  expect(lastSignOf({ first: payment(12) }, on(20, false))).toEqual(
    on(20, false),
  );
  expect(lastSignOf({ first: payment(28) })).toEqual(on(28, false));
  expect(lastSignOf({ first: payment(28) }, null)).toEqual(on(28, false));
  expect(lastSignOf({}, on(20, false))).toEqual(on(20, false));
  expect(lastSignOf({}, null)).toBeUndefined();
});
