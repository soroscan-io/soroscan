import { expect, test } from "vitest";
import { lookAlikesIn } from "./look-alikes";

const REAL = "GBM6" + "A".repeat(48) + "J3TT";
const FAKE = "GBM6" + "B".repeat(48) + "J3TT";
const OTHER = "GCKP" + "A".repeat(48) + "ZTVJ";

test("of two accounts that read the same, the one that moved less is the copy", () => {
  const moved = [
    { address: FAKE, total: 7n },
    { address: OTHER, total: 500n },
    { address: REAL, total: 9000n },
  ];
  expect(lookAlikesIn(moved)).toEqual(new Map([[FAKE, REAL]]));
});

test("an account that shows up twice does not look like itself", () => {
  const moved = [
    { address: REAL, total: 9000n },
    { address: OTHER, total: 1n },
    { address: REAL, total: 7n },
  ];
  expect(lookAlikesIn(moved).size).toBe(0);
});
