import { expect, test } from "vitest";
import { presentOperation } from "./activity";
import type { OperationRecord } from "./horizon/client";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const G2 = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
const C1 = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

function opRecord(overrides: Partial<OperationRecord>): OperationRecord {
  return {
    id: "1",
    paging_token: "100000001",
    transaction_hash: "ab".repeat(32),
    type: "payment",
    source_account: G1,
    ...overrides,
  };
}

test("payment maps parties, amount, and asset code", () => {
  const op = presentOperation(
    opRecord({
      type: "payment",
      from: G1,
      to: G2,
      amount: "12.5000000",
      asset_type: "native",
    }),
  );

  expect(op).toMatchObject({
    label: "Payment",
    family: "transfer",
    from: G1,
    to: G2,
    amount: "12.5000000",
    assetCode: "XLM",
  });
});

test("credit asset uses its sanitized code", () => {
  const op = presentOperation(
    opRecord({
      type: "payment",
      from: G1,
      to: G2,
      amount: "3750.0000000",
      asset_type: "credit_alphanum4",
      asset_code: "US\u202EDC",
    }),
  );

  expect(op.assetCode).toBe("US\uFFFDDC");
});

test("create account maps funder to new account with starting balance", () => {
  const op = presentOperation(
    opRecord({
      type: "create_account",
      funder: G1,
      account: G2,
      starting_balance: "5.0000000",
    }),
  );

  expect(op).toMatchObject({
    label: "Create account",
    from: G1,
    to: G2,
    amount: "5.0000000",
    assetCode: "XLM",
  });
});

const CONTRACT_SCVAL =
  "AAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQ==";
const TRANSFER_SCVAL = "AAAADwAAAAh0cmFuc2Zlcg==";
const INVOKE_FN = "HostFunctionTypeHostFunctionTypeInvokeContract";

test("contract call decodes target, function, and moved value", () => {
  const op = presentOperation(
    opRecord({
      type: "invoke_host_function",
      function: INVOKE_FN,
      address: "",
      parameters: [
        { type: "Address", value: CONTRACT_SCVAL },
        { type: "Sym", value: TRANSFER_SCVAL },
      ],
      asset_balance_changes: [
        {
          type: "transfer",
          from: G1,
          to: G2,
          amount: "479.0000000",
          asset_type: "native",
        },
      ],
    }),
  );

  expect(op).toMatchObject({
    label: "Contract call",
    detail: "transfer",
    from: G1,
    to: C1,
    amount: "479.0000000",
    assetCode: "XLM",
  });
});

test("dex offers show the amount and asset being sold or bought", () => {
  const sells = presentOperation(
    opRecord({
      type: "manage_sell_offer",
      amount: "100.0000000",
      selling_asset_type: "credit_alphanum4",
      selling_asset_code: "USDC",
    }),
  );
  const buys = presentOperation(
    opRecord({
      type: "manage_buy_offer",
      amount: "7.0000000",
      buying_asset_type: "native",
    }),
  );

  expect(sells).toMatchObject({ amount: "100.0000000", assetCode: "USDC" });
  expect(buys).toMatchObject({ amount: "7.0000000", assetCode: "XLM" });
});

test("change trust points at the issuer being trusted", () => {
  const op = presentOperation(
    opRecord({
      type: "change_trust",
      trustor: G1,
      trustee: G2,
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
    }),
  );

  expect(op).toMatchObject({ from: G1, to: G2, assetCode: "USDC" });
});

test("contract call targets the invoked contract when horizon exposes it", () => {
  const named = presentOperation(
    opRecord({ type: "invoke_host_function", address: C1 }),
  );
  const unnamed = presentOperation(
    opRecord({ type: "invoke_host_function", address: "" }),
  );

  expect(named).toMatchObject({
    label: "Contract call",
    family: "contract",
    from: G1,
    to: C1,
  });
  expect(unnamed.to).toBeUndefined();
});

test("unknown operation types humanize instead of going unnamed", () => {
  const op = presentOperation(opRecord({ type: "some_future_op" }));

  expect(op).toMatchObject({
    label: "some future op",
    family: "other",
    from: G1,
  });
});

test("counterparty-less operations carry a destination hint", () => {
  const offer = presentOperation(
    opRecord({
      type: "manage_sell_offer",
      amount: "5.0000000",
      selling_asset_type: "native",
    }),
  );
  const options = presentOperation(opRecord({ type: "set_options" }));
  const call = presentOperation(
    opRecord({ type: "invoke_host_function", address: "" }),
  );
  const claimable = presentOperation(
    opRecord({
      type: "create_claimable_balance",
      amount: "9.0000000",
      asset: "USDC:" + G2,
    }),
  );

  expect(offer.toHint).toBe("order book");
  expect(options.toHint).toBe("own account");
  expect(call.toHint).toBe("contract");
  expect(claimable).toMatchObject({
    toHint: "claimable balance",
    amount: "9.0000000",
    assetCode: "USDC",
  });
});

test("clawback flows from the holder back to the issuer", () => {
  const op = presentOperation(
    opRecord({
      type: "clawback",
      source_account: G2,
      from: G1,
      amount: "3.0000000",
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
    }),
  );

  expect(op).toMatchObject({ from: G1, to: G2, amount: "3.0000000" });
});

test("malformed amounts are dropped, not rendered", () => {
  const op = presentOperation(
    opRecord({
      type: "payment",
      from: G1,
      to: G2,
      amount: "12,5 lumens",
      asset_type: "native",
    }),
  );

  expect(op.amount).toBeUndefined();
});

test("asset codes longer than the protocol cap are rejected", () => {
  const op = presentOperation(
    opRecord({
      type: "payment",
      from: G1,
      to: G2,
      amount: "1.0000000",
      asset_type: "credit_alphanum12",
      asset_code: "WAYTOOLONGCODE",
    }),
  );

  expect(op.assetCode).toBeUndefined();
});

test("a path payment carries both sides of the conversion", () => {
  const op = presentOperation({
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    type: "path_payment_strict_send",
    source_account: G1,
    from: G1,
    to: G2,
    amount: "0.8488837",
    asset_type: "credit_alphanum4",
    asset_code: "PYUSD",
    source_amount: "5.0000000",
    source_asset_type: "native",
    path: [
      { asset_type: "credit_alphanum4", asset_code: "USDZ" },
      { asset_type: "credit_alphanum4", asset_code: "USDC" },
    ],
  });

  expect(op.sourceAmount).toBe("5.0000000");
  expect(op.sourceAssetCode).toBe("XLM");
  expect(op.assetCode).toBe("PYUSD");
  expect(op.hops).toBe(2);
  // two different assets is a trade, and the tag should say so
  expect(op).toMatchObject({ label: "Swap", family: "dex" });
});

test("a trustline carries the ceiling it sets", () => {
  const op = presentOperation({
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    type: "change_trust",
    source_account: G1,
    trustor: G1,
    trustee: G2,
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    limit: "922337203685.4775807",
  });

  expect(op.assetCode).toBe("USDC");
  expect(op.to).toBe(G2);
  expect(op.limit).toBe("922337203685.4775807");
});

test("a retired trustline keeps its zero rather than losing it", () => {
  // zero is what retires the line, so it must survive as a value
  const op = presentOperation({
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    type: "change_trust",
    source_account: G1,
    trustee: G2,
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    limit: "0",
  });

  expect(op.limit).toBe("0");
});

test("an offer names what it wants as well as what it gives", () => {
  const op = presentOperation({
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    type: "manage_sell_offer",
    source_account: G1,
    amount: "26.5395094",
    price: "362.9500581",
    selling_asset_type: "native",
    buying_asset_type: "credit_alphanum4",
    buying_asset_code: "LMX",
  });

  expect(op.assetCode).toBe("XLM");
  expect(op.buyingAssetCode).toBe("LMX");
  expect(op.price).toBe("362.9500581");
});

test("a path payment in one asset is not labelled a swap", () => {
  const op = presentOperation({
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    type: "path_payment_strict_send",
    source_account: G1,
    from: G1,
    to: G2,
    amount: "5.0000000",
    asset_type: "native",
    source_amount: "5.0000000",
    source_asset_type: "native",
  });

  expect(op).toMatchObject({ label: "Path payment", family: "transfer" });
});

test("two assets that share a code but not an issuer are a swap", () => {
  const op = presentOperation({
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    type: "path_payment_strict_send",
    source_account: G1,
    from: G1,
    to: G1,
    amount: "5.0000000",
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: G1,
    source_amount: "5.0000000",
    source_asset_type: "credit_alphanum4",
    source_asset_code: "USDC",
    source_asset_issuer: G2,
  });

  expect(op.label).toBe("Swap");
});
