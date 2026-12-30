import { expect, test } from "vitest";
import {
  isOlder,
  isToken,
  ledgerToken,
  placeOfToken,
  placeText,
  readPlace,
  tokenOfPlace,
} from "./ledger-place";

test("a place is written and read the same way", () => {
  for (const text of ["38115806-122", "3-0", "4294967295-1048575"]) {
    expect(placeText(readPlace(text)!)).toBe(text);
  }
  expect(readPlace("38115806-122")).toEqual({ ledger: 38115806, place: 122 });
});

test("nothing else is a place", () => {
  for (const text of [
    "",
    "38115806",
    "38115806-",
    "-122",
    "0-1",
    "038115806-122",
    "38115806-0122",
    "38115806-122-1",
    " 38115806-122",
    "38115806-122\n",
    "4294967296-0",
    "38115806-1048576",
    "a".repeat(64),
  ]) {
    expect(readPlace(text), text).toBeUndefined();
  }
});

// the third operation of the 122nd transaction of ledger 38,115,806
const OPERATION = "163706140231180291";

test("the number of an operation says where its transaction is", () => {
  expect(placeOfToken(OPERATION)).toEqual({ ledger: 38115806, place: 121 });
});

test("a transaction has the number below its first operation", () => {
  const token = tokenOfPlace({ ledger: 38115806, place: 121 });
  expect(token).toBe("163706140231180288");
  expect(placeOfToken(token)).toEqual({ ledger: 38115806, place: 121 });
  expect(tokenOfPlace({ ledger: 38115806, place: 0 })).toBe(
    "163706140230684672",
  );
});

test("the ledger decides what is older, and within one the place", () => {
  const at = { ledger: 5, place: 3 };
  expect(isOlder({ ledger: 4, place: 9 }, at)).toBe(true);
  expect(isOlder({ ledger: 5, place: 2 }, at)).toBe(true);
  expect(isOlder(at, at)).toBe(false);
  expect(isOlder({ ledger: 5, place: 10 }, at)).toBe(false);
  expect(isOlder({ ledger: 6, place: 0 }, at)).toBe(false);
});

test("a ledger starts above all that is older than its first transaction", () => {
  expect(ledgerToken(38115806)).toBe("163706140230680576");
  expect(placeOfToken("163706140230680576")).toEqual({
    ledger: 38115806,
    place: 0,
  });
  const firstOperation = "163706140230684673";
  expect(placeOfToken(firstOperation)).toEqual({ ledger: 38115806, place: 0 });
});

test("numbers that a javascript number cannot hold stay exact", () => {
  // as a number it would be the same as the one below it
  const token = "284498629392076801";
  expect(Number(token)).toBe(Number("284498629392076800"));
  expect(tokenOfPlace(placeOfToken(token))).toBe("284498629392076800");
  expect(placeOfToken("18446744073709551615")).toEqual({
    ledger: 4294967295,
    place: 1048574,
  });
});

test("only digits are a number of Horizon", () => {
  expect(isToken(OPERATION)).toBe(true);
  for (const text of ["", "now", "-1", "1e5", "0x10", "1".repeat(20)]) {
    expect(isToken(text), text).toBe(false);
  }
});
