import { expect, test } from "vitest";
import {
  movementsFor,
  movementsIn,
  movementsOf,
  netBalanceChanges,
} from "./balance-changes";
import type { EffectRecord, OperationRecord } from "./horizon/client";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const G2 = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
const KALE = "GBDVX4VELCDSQ54KQJYTNHXAHFLBCA77ZY2USQBM4CSHTTV7DME7KALE";
const OTHER = "GBEUJWAVFYLJZKTQTZHUPQE3PZBWSTRIRRWLIVCAJNL5FUEIIUYVJZ7F";

function credit(account: string, amount: string, issuer = KALE): EffectRecord {
  return {
    id: `${account}-${amount}-c`,
    type: "account_credited",
    account,
    amount,
    asset_type: "credit_alphanum4",
    asset_code: "KALE",
    asset_issuer: issuer,
  };
}

function debit(account: string, amount: string): EffectRecord {
  return {
    id: `${account}-${amount}-d`,
    type: "account_debited",
    account,
    amount,
    asset_type: "native",
  };
}

test("adds up the many small credits a payout splits into", () => {
  const effects = [
    credit(G1, "0.9859848"),
    credit(G1, "0.9627242"),
    credit(G1, "1.1568700"),
  ];

  expect(netBalanceChanges(effects)).toEqual([
    { holder: G1, assetCode: "KALE", assetIssuer: KALE, amount: "3.105579" },
  ]);
});

test("credits and debits of one asset settle into a signed total", () => {
  const effects = [debit(G1, "12.5000000"), debit(G1, "0.5000000")];

  expect(netBalanceChanges(effects)).toEqual([
    { holder: G1, assetCode: "XLM", assetIssuer: undefined, amount: "-13" },
  ]);
});

test("an asset that only passed through leaves no row", () => {
  const effects = [
    { ...credit(G1, "5.0000000"), id: "in" },
    {
      ...debit(G1, "5.0000000"),
      id: "out",
      asset_type: "credit_alphanum4",
      asset_code: "KALE",
      asset_issuer: KALE,
    },
  ];

  expect(netBalanceChanges(effects)).toEqual([]);
});

test("the same code from a different issuer is a different asset", () => {
  const effects = [credit(G1, "1.0000000"), credit(G1, "2.0000000", OTHER)];

  expect(netBalanceChanges(effects)).toEqual([
    { holder: G1, assetCode: "KALE", assetIssuer: KALE, amount: "1" },
    { holder: G1, assetCode: "KALE", assetIssuer: OTHER, amount: "2" },
  ]);
});

test("each account keeps its own total", () => {
  const effects = [credit(G1, "1.0000000"), credit(G2, "2.5000000")];

  expect(netBalanceChanges(effects).map((c) => c.amount)).toEqual(["1", "2.5"]);
});

test("precision survives amounts a float would round", () => {
  const effects = [credit(G1, "0.0000001"), credit(G1, "0.0000002")];

  expect(netBalanceChanges(effects)[0].amount).toBe("0.0000003");
});

test("effects that are not balance movements are ignored", () => {
  const effects: EffectRecord[] = [
    { id: "1", type: "trustline_created", account: G1 },
    { id: "2", type: "account_credited", account: G1, amount: "not a number" },
    credit(G1, "1.0000000"),
  ];

  expect(netBalanceChanges(effects)).toEqual([
    { holder: G1, assetCode: "KALE", assetIssuer: KALE, amount: "1" },
  ]);
});

test("a contract effect belongs to the contract, not to the caller", () => {
  // Horizon repeats the calling account on every contract effect, so the
  // contract field is the only thing that says whose balance moved
  const router = "CAS5PJYZQ74Z7W3YO24J6MX47WG6UFY52Z4JESCAE5I4COZFPAN664B3";
  const effects: EffectRecord[] = [
    {
      id: "1",
      type: "contract_credited",
      account: G1,
      contract: router,
      amount: "5.9039710",
      asset_type: "native",
    },
    {
      id: "2",
      type: "account_debited",
      account: G1,
      amount: "5.9039710",
      asset_type: "native",
    },
  ];

  expect(netBalanceChanges(effects)).toEqual([
    {
      holder: router,
      assetCode: "XLM",
      assetIssuer: undefined,
      amount: "5.903971",
    },
    {
      holder: G1,
      assetCode: "XLM",
      assetIssuer: undefined,
      amount: "-5.903971",
    },
  ]);
});

/** Puts an effect under one of the operations of its transaction. */
function under(operationId: string, effect: EffectRecord): EffectRecord {
  const href = `https://horizon.stellar.org/operations/${operationId}`;
  return { ...effect, _links: { operation: { href } } };
}

/** One side of a trade: what an account got, and what it gave for that. */
function trade(
  account: string,
  [bought, boughtCode]: [amount: string, code: string],
  [sold, soldCode]: [amount: string, code: string],
): EffectRecord {
  return {
    id: `${account}-${bought}-${sold}`,
    type: "trade",
    account,
    bought_amount: bought,
    bought_asset_type: "credit_alphanum4",
    bought_asset_code: boughtCode,
    bought_asset_issuer: OTHER,
    sold_amount: sold,
    sold_asset_type: "credit_alphanum4",
    sold_asset_code: soldCode,
    sold_asset_issuer: OTHER,
  };
}

/** The totals as short lines, to read them at a glance. */
function totals(effects: EffectRecord[]): string[] {
  return netBalanceChanges(effects).map(
    ({ holder, assetCode, amount }) =>
      `${{ [G1]: "one", [G2]: "two" }[holder] ?? "three"} ${amount} ${assetCode}`,
  );
}

test("a movement knows the operation it came out of", () => {
  const [known, unknown] = movementsIn([
    under("2753251891", credit(G1, "1.0000000")),
    under("", credit(G1, "1.0000000")),
  ]);

  expect(known.operationId).toBe("2753251891");
  expect(unknown.operationId).toBeUndefined();
});

test("a new account begins with what its creator paid", () => {
  const effects: EffectRecord[] = [
    {
      id: "1",
      type: "account_created",
      account: G2,
      starting_balance: "1.0100000",
    },
    debit(G1, "1.0100000"),
    { id: "3", type: "signer_created", account: G2 },
  ];

  expect(totals(effects)).toEqual(["two 1.01 XLM", "one -1.01 XLM"]);
});

test("an account that a contract opened is paid once", () => {
  const paid = { ...debit(G2, "2.0000000"), type: "account_credited" };
  const opened: EffectRecord = {
    id: "3",
    type: "account_created",
    account: G2,
    starting_balance: "2.0000000",
  };

  expect(totals([paid, opened])).toEqual(["two 2 XLM"]);
  expect(totals([opened])).toEqual(["two 2 XLM"]);
});

test("an offer that trades at once changes both sides", () => {
  const effects = [
    trade(G1, ["109.6498754", "BTCZ"], ["0.0542739", "USDZ"]),
    trade(G2, ["0.0542739", "USDZ"], ["109.6498754", "BTCZ"]),
  ];

  expect(totals(effects)).toEqual([
    "one 109.6498754 BTCZ",
    "one -0.0542739 USDZ",
    "two 0.0542739 USDZ",
    "two -109.6498754 BTCZ",
  ]);
});

test("a payment converted on its way counts once for its sender, and for whoever traded", () => {
  const asset = { asset_type: "credit_alphanum4", asset_issuer: OTHER };
  const effects = [
    {
      ...credit(KALE, "364.9981632"),
      ...asset,
      asset_code: "ZARZ",
    },
    { ...debit(G1, "18.9800000"), ...asset, asset_code: "EURZ" },
    trade(G1, ["20.4921644", "USDZ"], ["18.9800000", "EURZ"]),
    trade(G2, ["18.9800000", "EURZ"], ["20.4921644", "USDZ"]),
    trade(G1, ["364.9981632", "ZARZ"], ["20.4921644", "USDZ"]),
    trade(G2, ["20.4921644", "USDZ"], ["364.9981632", "ZARZ"]),
  ].map((effect) => under("7", effect));

  expect(totals(effects)).toEqual([
    "three 364.9981632 ZARZ",
    "one -18.98 EURZ",
    "two 18.98 EURZ",
    "two -364.9981632 ZARZ",
  ]);
});

test("a trade counts for somebody who paid in another operation", () => {
  const effects = [
    under("1", debit(G1, "5.0000000")),
    under("2", trade(G1, ["2.0000000", "USDZ"], ["1.0000000", "EURZ"])),
  ];

  expect(totals(effects)).toEqual(["one -5 XLM", "one 2 USDZ", "one -1 EURZ"]);
});

test("what goes into a pool leaves the account, and comes back out of it", () => {
  const reserves = [
    { asset: "native", amount: "1.4592900" },
    { asset: `XTAR:${KALE}`, amount: "49937.4014722" },
  ];
  const at = { id: "1", account: G1 };

  expect(
    totals([
      { ...at, type: "liquidity_pool_deposited", reserves_deposited: reserves },
    ]),
  ).toEqual(["one -1.45929 XLM", "one -49,937.4014722 XTAR"]);
  expect(
    totals([
      { ...at, type: "liquidity_pool_withdrew", reserves_received: reserves },
    ]),
  ).toEqual(["one 1.45929 XLM", "one 49,937.4014722 XTAR"]);
});

function operation(
  type: string,
  overrides: Partial<OperationRecord>,
): OperationRecord {
  return {
    id: "1",
    paging_token: "1",
    transaction_hash: "a".repeat(64),
    type,
    source_account: G1,
    ...overrides,
  };
}

/** What moved for the account, as signed stroops by asset. */
function moved(...operations: OperationRecord[]): Record<string, bigint> {
  return Object.fromEntries(
    movementsOf(operations, G1)!.map(({ assetCode, stroops }) => [
      assetCode,
      stroops,
    ]),
  );
}

test("a payment is out for one side and in for the other", () => {
  const payment = operation("payment", {
    from: G1,
    to: G2,
    amount: "2.5000000",
    asset_type: "native",
  });
  expect(moved(payment)).toEqual({ XLM: -25_000_000n });
  expect(movementsOf([payment], G2)![0].stroops).toBe(25_000_000n);
  expect(moved({ ...payment, transaction_successful: false })).toEqual({});
});

test("a swap is out in one asset and in in another", () => {
  expect(
    moved(
      operation("path_payment_strict_send", {
        from: G1,
        to: G1,
        source_amount: "5.0000000",
        source_asset_type: "native",
        amount: "120.0000000",
        asset_type: "credit_alphanum4",
        asset_code: "KALE",
        asset_issuer: KALE,
      }),
    ),
  ).toEqual({ XLM: -50_000_000n, KALE: 1_200_000_000n });
});

test("a new account, a payment to claim and a pool all move money", () => {
  const reserves = [
    { asset: "native", amount: "1.0000000" },
    { asset: `KALE:${KALE}`, amount: "9.0000000" },
  ];
  expect(
    moved(
      operation("create_account", {
        funder: G2,
        account: G1,
        starting_balance: "3.0000000",
      }),
    ),
  ).toEqual({ XLM: 30_000_000n });
  expect(
    moved(
      operation("create_claimable_balance", {
        asset: `KALE:${KALE}`,
        amount: "4.0000000",
      }),
    ),
  ).toEqual({ KALE: -40_000_000n });
  expect(
    moved(
      operation("liquidity_pool_deposit", { reserves_deposited: reserves }),
    ),
  ).toEqual({ XLM: -10_000_000n, KALE: -90_000_000n });
  expect(
    moved(
      operation("liquidity_pool_withdraw", { reserves_received: reserves }),
    ),
  ).toEqual({ XLM: 10_000_000n, KALE: 90_000_000n });
});

test("many calls of one transaction settle into one amount per asset", () => {
  const change = (from: string, to: string, amount: string) => ({
    type: "transfer",
    from,
    to,
    amount,
    asset_type: "native",
  });
  expect(
    moved(
      operation("invoke_host_function", {
        asset_balance_changes: [
          change(G1, OTHER, "7.0000000"),
          change(OTHER, G1, "2.0000000"),
        ],
      }),
      operation("payment", {
        from: OTHER,
        to: G1,
        amount: "1.0000000",
        asset_type: "native",
      }),
    ),
  ).toEqual({ XLM: -40_000_000n });
});

test("a record that names no amount leaves the whole sum open", () => {
  const payment = operation("payment", {
    from: G1,
    to: G2,
    amount: "100.0000000",
    asset_type: "native",
  });
  for (const silent of [
    operation("claim_claimable_balance", {}),
    operation("account_merge", { account: G2, into: G1 }),
    operation("manage_sell_offer", { amount: "5.0000000" }),
    operation("manage_buy_offer", { amount: "5.0000000" }),
    operation("create_passive_sell_offer", { amount: "5.0000000" }),
  ]) {
    expect(movementsOf([payment, silent], G1)).toBeUndefined();
    // what was refused moved nothing, and that is known
    const refused = { ...silent, transaction_successful: false };
    expect(movementsOf([refused], G1)).toEqual([]);
  }
  const takenBack = operation("manage_sell_offer", { amount: "0.0000000" });
  expect(moved(payment, takenBack)).toEqual({ XLM: -1_000_000_000n });
});

test("the effects tell what was left for one account", () => {
  const effects = [
    credit(G1, "100.0000000"),
    { ...credit(G1, "100.0000000"), id: "out", type: "account_debited" },
    credit(G2, "100.0000000"),
    debit(G1, "0.5000000"),
  ];
  expect(movementsFor(effects, G1)).toEqual([
    {
      holder: G1,
      assetCode: "XLM",
      assetIssuer: undefined,
      stroops: -5_000_000n,
    },
  ]);
});
