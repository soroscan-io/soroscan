import { expect, test } from "vitest";
import type { AssetStatRecord } from "@/lib/horizon/client";
import { formatShareOf, supplyParts } from "./asset-supply";

const stat: AssetStatRecord = {
  asset_type: "credit_alphanum4",
  asset_code: "ABC",
  asset_issuer: "GISSUER",
  num_claimable_balances: 3,
  num_liquidity_pools: 0,
  num_contracts: 2,
  accounts: {
    authorized: 10,
    authorized_to_maintain_liabilities: 1,
    unauthorized: 500,
  },
  balances: {
    authorized: "100.0000000",
    authorized_to_maintain_liabilities: "20.0000000",
    unauthorized: "5.0000001",
  },
  claimable_balances_amount: "1.0000000",
  liquidity_pools_amount: "0.0000000",
  contracts_amount: "922337203685.4775807",
};

test("adds up where all of an asset sits, to the last stroop", () => {
  const { total, parts } = supplyParts(stat);
  expect(parts).toEqual([
    { place: "accounts", amount: 1_200_000_000n, places: 11 },
    { place: "contracts", amount: 9_223_372_036_854_775_807n, places: 2 },
    { place: "unclaimed", amount: 10_000_000n, places: 3 },
    { place: "frozen", amount: 50_000_001n },
  ]);
  expect(total).toBe(
    1_200_000_000n + 9_223_372_036_854_775_807n + 10_000_000n + 50_000_001n,
  );
});

test("an asset nobody holds has no parts", () => {
  const { asset_type, asset_code, asset_issuer } = stat;
  expect(supplyParts({ asset_type, asset_code, asset_issuer })).toEqual({
    total: 0n,
    parts: [],
  });
});

test("writes shares so that a small one is never nothing", () => {
  expect(formatShareOf(1n, 1n)).toBe("100%");
  expect(formatShareOf(867n, 1000n)).toBe("87%");
  expect(formatShareOf(77n, 10_000n)).toBe("0.8%");
  expect(formatShareOf(115n, 10_000n)).toBe("1.2%");
  expect(formatShareOf(2n, 100n)).toBe("2%");
  expect(formatShareOf(1n, 1_000_000n)).toBe("<0.1%");
});
