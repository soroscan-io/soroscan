import { expect, test } from "vitest";
import {
  isFixed,
  isLocked,
  issuerPowers,
  paymentRule,
  signersNeeded,
  sortedBalances,
  whoSigns,
  xlmBreakdown,
} from "./account";
import type { AccountRecord, BalanceRecord } from "./horizon/client";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";

function account(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: G,
    account_id: G,
    sequence: "203069091936010245",
    subentry_count: 0,
    last_modified_ledger: 64000123,
    balances: [{ balance: "100.0000000", asset_type: "native" }],
    signers: [{ key: G, weight: 1, type: "ed25519_public_key" }],
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    flags: {
      auth_required: false,
      auth_revocable: false,
      auth_immutable: false,
      auth_clawback_enabled: false,
    },
    ...overrides,
  };
}

test("a bare account reserves the two base entries", () => {
  expect(xlmBreakdown(account())).toEqual({
    total: 1_000_000_000n,
    reserved: 10_000_000n,
    liabilities: 0n,
    spendable: 990_000_000n,
  });
});

test("every subentry adds half an XLM to the reserve", () => {
  const breakdown = xlmBreakdown(account({ subentry_count: 3 }));

  expect(breakdown?.reserved).toBe(25_000_000n);
  expect(breakdown?.spendable).toBe(975_000_000n);
});

test("sponsoring another account's entries is paid for here", () => {
  const breakdown = xlmBreakdown(
    account({ subentry_count: 1, num_sponsoring: 2 }),
  );

  expect(breakdown?.reserved).toBe(25_000_000n);
});

test("entries someone else sponsors are not reserved here", () => {
  const breakdown = xlmBreakdown(
    account({ subentry_count: 4, num_sponsored: 4 }),
  );

  expect(breakdown?.reserved).toBe(10_000_000n);
});

test("an account sponsored past its own base entries reserves nothing", () => {
  const breakdown = xlmBreakdown(account({ num_sponsored: 5 }));

  expect(breakdown?.reserved).toBe(0n);
  expect(breakdown?.spendable).toBe(1_000_000_000n);
});

test("selling liabilities are held back on top of the reserve", () => {
  const breakdown = xlmBreakdown(
    account({
      balances: [
        {
          balance: "100.0000000",
          asset_type: "native",
          selling_liabilities: "10.0000000",
        },
      ],
    }),
  );

  expect(breakdown?.liabilities).toBe(100_000_000n);
  expect(breakdown?.spendable).toBe(890_000_000n);
});

test("an account below its reserve is spendable zero, never negative", () => {
  const breakdown = xlmBreakdown(
    account({
      subentry_count: 10,
      balances: [{ balance: "1.0000000", asset_type: "native" }],
    }),
  );

  expect(breakdown?.spendable).toBe(0n);
});

test("precision survives a balance a float would round", () => {
  const breakdown = xlmBreakdown(
    account({
      balances: [{ balance: "922337203685.4775807", asset_type: "native" }],
    }),
  );

  expect(breakdown?.total).toBe(9_223_372_036_854_775_807n);
  expect(breakdown?.spendable).toBe(9_223_372_036_844_775_807n);
});

test("a contract account with no XLM entry has no breakdown", () => {
  expect(xlmBreakdown(account({ balances: [] }))).toBeUndefined();
});

test("balances read XLM first, then by code, with empty ones last", () => {
  const balances: BalanceRecord[] = [
    { balance: "0", asset_type: "credit_alphanum4", asset_code: "AQUA" },
    { balance: "1", asset_type: "credit_alphanum4", asset_code: "USDC" },
    { balance: "2", asset_type: "liquidity_pool_shares" },
    { balance: "3", asset_type: "credit_alphanum4", asset_code: "KALE" },
    { balance: "0", asset_type: "native" },
  ];

  expect(
    sortedBalances(account({ balances })).map(
      (balance) => balance.asset_code ?? balance.asset_type,
    ),
  ).toEqual(["native", "KALE", "USDC", "liquidity_pool_shares", "AQUA"]);
});

function signedBy(weights: number[], needed: number) {
  return account({
    signers: weights.map((weight, index) => ({
      key: `G${index}`,
      weight,
      type: "ed25519_public_key",
    })),
    thresholds: {
      low_threshold: 0,
      med_threshold: needed,
      high_threshold: needed,
    },
  });
}

test("counts the signers a payment takes, where it is the same for all", () => {
  for (const [weights, needed, count] of [
    [[1], 0, 1],
    [[1, 1, 1], 2, 2],
    // not equal, but any of them is enough, and here any two
    [[5, 1], 1, 1],
    [[3, 0, 2, 2], 4, 2],
  ] as const) {
    expect(paymentRule(signedBy([...weights], needed))).toEqual({
      kind: "count",
      needed: count,
    });
  }
});

test("names the weight a payment takes, where some signers count for more", () => {
  for (const [weights, needed] of [
    [[20, 10, 10], 20],
    [[1, 10, 5], 15],
    [[1, 2], 2],
  ] as const) {
    expect(paymentRule(signedBy([...weights], needed))).toEqual({
      kind: "weight",
      needed,
    });
  }
});

test("an account whose signers are too weak is locked", () => {
  for (const account of [
    signedBy([0], 0),
    signedBy([1, 1], 3),
    signedBy([], 0),
  ]) {
    expect(paymentRule(account)).toEqual({ kind: "nobody" });
    expect(isLocked(account)).toBe(true);
    expect(isFixed(account)).toBe(true);
  }
  expect(isLocked(signedBy([1], 0))).toBe(false);
  expect(isLocked(signedBy([1, 1], 2))).toBe(false);
});

test("an account is not locked while its rules can still be changed", () => {
  const account = signedBy([1], 0);
  const thresholds = { low_threshold: 0, med_threshold: 255 };
  const open = { ...account, thresholds: { ...thresholds, high_threshold: 1 } };
  expect(paymentRule(open)).toEqual({ kind: "nobody" });
  expect(isLocked(open)).toBe(false);
  expect(isFixed(open)).toBe(false);
  expect(
    isLocked({ ...account, thresholds: { ...thresholds, high_threshold: 2 } }),
  ).toBe(true);
});

test("a key too light to change the rules can still pay", () => {
  const account = signedBy([1], 0);
  const thresholds = { low_threshold: 0, med_threshold: 1, high_threshold: 5 };
  expect(paymentRule({ ...account, thresholds })).toMatchObject({ needed: 1 });
  expect(isLocked({ ...account, thresholds })).toBe(false);
  expect(isFixed({ ...account, thresholds })).toBe(true);
});

test.each([
  [1, 3, "one of its 3 signers"],
  [2, 3, "any 2 of its 3 signers"],
  [2, 2, "both of its signers"],
  [5, 5, "all 5 of its signers"],
])("%d of %d signers in words", (needed, signers, words) => {
  expect(signersNeeded(needed, signers, "its")).toBe(words);
  expect(signersNeeded(needed, signers, "these")).toBe(
    words.replace("its", "these"),
  );
});

test.each([
  { weights: [1], needed: 0, words: "one key is enough to sign for it" },
  // one without weight signs nothing
  { weights: [0, 1], needed: 1, words: "one key is enough to sign for it" },
  { weights: [1, 5], needed: 1, words: "one of its 2 signers is enough" },
  {
    weights: [1, 1, 1],
    needed: 2,
    words: "any 2 of its 3 signers have to sign",
  },
  { weights: [1, 1], needed: 2, words: "both of its signers have to sign" },
  {
    weights: [20, 10, 10],
    needed: 20,
    words: "its 3 signers need a weight of 20",
  },
  { weights: [0], needed: 0, words: "nobody can sign for it any more" },
])("signers of $weights who need $needed: $words", (rule) => {
  expect(whoSigns(signedBy(rule.weights, rule.needed))).toBe(rule.words);
});

test("signers who can only change the rules are no lock", () => {
  const thresholds = { low_threshold: 0, med_threshold: 255 };
  const rules = { ...thresholds, high_threshold: 1 };
  expect(whoSigns({ ...signedBy([1], 0), thresholds: rules })).toBe(
    "nobody can sign for it now, but its signers can change that",
  );
});

test("only the powers an issuer kept are named", () => {
  expect(issuerPowers({ auth_required: true, auth_revocable: false })).toEqual([
    "choose its holders",
  ]);
  expect(
    issuerPowers({ auth_revocable: true, auth_clawback_enabled: true }),
  ).toEqual(["freeze balances", "take tokens back"]);
  expect(issuerPowers({ auth_immutable: true })).toEqual([]);
});
