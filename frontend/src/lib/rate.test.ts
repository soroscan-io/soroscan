import { expect, test } from "vitest";
import {
  changeBetween,
  convert,
  formatChange,
  formatRate,
  inverseOf,
  parseRate,
  through,
} from "./rate";

const rate = (n: bigint, d: bigint) => ({ n, d });

test("reads a ratio and refuses what is none", () => {
  expect(parseRate({ n: "23", d: "200" })).toEqual(rate(23n, 200n));
  expect(parseRate({ n: 23, d: 200 })).toEqual(rate(23n, 200n));
  expect(parseRate({ n: "1", d: "0" })).toBeUndefined();
  expect(parseRate({ n: "-1", d: "2" })).toBeUndefined();
  expect(parseRate({ n: "1.5", d: "2" })).toBeUndefined();
  expect(parseRate(undefined)).toBeUndefined();
});

test("a price keeps its digits however small or large it is", () => {
  expect(formatRate(rate(23n, 200n))).toBe("0.115");
  expect(formatRate(rate(1_152_461n, 10_000_000n))).toBe("0.1152");
  expect(formatRate(rate(189n, 1_000_000n))).toBe("0.000189");
  expect(formatRate(rate(1n, 1n))).toBe("1");
  expect(formatRate(rate(8_736_214n, 1_000_000n))).toBe("8.736");
  expect(formatRate(rate(1_234_567_891n, 10_000n))).toBe("123,457");
});

test("converts an amount without rounding it on the way", () => {
  const huge = 9_223_372_036_854_775_807n;
  expect(convert(huge, rate(1n, 1n))).toBe(huge);
  expect(convert(10_000_000n, rate(23n, 200n))).toBe(1_150_000n);
});

test("prices one asset in another through a third", () => {
  const tokenInXlm = rate(1n, 600n);
  const xlmInUsdc = rate(23n, 200n);
  expect(formatRate(through(tokenInXlm, xlmInUsdc))).toBe("0.0001917");
  expect(inverseOf(xlmInUsdc)).toEqual(rate(200n, 23n));
});

test("says how far a price moved", () => {
  const change = (from: bigint, to: bigint) =>
    formatChange(changeBetween(rate(from, 100n), rate(to, 100n)));
  expect(change(100n, 102n)).toBe("+2%");
  expect(change(200n, 197n)).toBe("-1.5%");
  expect(change(100n, 100n)).toBe("0%");
});
