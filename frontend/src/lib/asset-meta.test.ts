import { expect, test } from "vitest";
import { whatItIs } from "./asset-meta";

test.each([
  [{ name: "USD Coin", description: "It is a dollar." }, "USD Coin"],
  [{ name: "usdc", description: "It is a dollar. Buy it." }, "It is a dollar."],
  [
    { description: "Money, Inc. has ended www.money.example! See there." },
    "Money, Inc. has ended www.money.example!",
  ],
  [{ description: "a dollar" }, "a dollar"],
  [{ name: "", description: "A dollar" }, "A dollar"],
  [{ name: "USDC", description: "" }, undefined],
  [{}, undefined],
  [null, undefined],
])("of %j the issuer only needs to say %j", (said, words) => {
  expect(whatItIs("USDC", said)).toBe(words);
});
