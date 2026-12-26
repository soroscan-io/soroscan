import { expect, test } from "vitest";
import { contractLife } from "./contract-life";

test("a contract is kept until its last ledger has passed", () => {
  expect(contractLife(1_100, 1_000)).toBe(500_000);
  expect(contractLife(1_000, 1_000)).toBe(0);
  expect(contractLife(999, 1_000)).toBeNull();
  // how providers report one that is archived
  expect(contractLife(0, 1_000)).toBeNull();
});
