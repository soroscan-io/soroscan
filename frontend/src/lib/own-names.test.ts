import { expect, test } from "vitest";
import { ownNamesIn, pairsIn } from "./own-names";

test("knows only names that leave something to read", () => {
  const names = ownNamesIn([
    { contract: "CA", name: "Fixed pool" },
    { contract: "CB", name: "\u202e\u200b" },
    { contract: "CC", name: "" },
    { contract: "CD" },
    { contract: "CE", name: "  " },
  ]);
  expect([...names]).toEqual([["CA", "Fixed pool"]]);
});

test("a pool is described by its tokens, if all of them have a name", () => {
  const codes = new Map([
    ["X", "XLM"],
    ["U", "USDC"],
  ]);
  const pool = (contract: string, ...tokens: string[]) => ({
    contract,
    tokens: tokens.map((asset) => ({ asset })),
  });
  const pairs = pairsIn(
    [pool("CA", "X", "U"), pool("CB", "X", "?"), pool("CC", "X"), pool("CD")],
    (token) => codes.get(token),
  );
  expect([...pairs]).toEqual([["CA", "XLM/USDC"]]);
});
