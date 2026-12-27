import { expect, test } from "vitest";
import { KALE_CONTRACTS } from "./kale";
import { readId } from "./search";

test("every contract of the list has a valid address", () => {
  const kinds = [...KALE_CONTRACTS].map((address) => readId(address)?.type);
  expect(new Set(kinds)).toEqual(new Set(["contract"]));
});
