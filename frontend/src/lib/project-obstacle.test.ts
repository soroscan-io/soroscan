import { expect, test } from "vitest";
import { obstacleFor, titleOf } from "./project-obstacle";

const CONTRACT = "CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

test("what is nearest goes first: another group, then the filters", () => {
  expect(obstacleFor("lend", 2, 5)).toEqual({ kind: "group", others: 2 });
  expect(obstacleFor("lend", 0, 5)).toEqual({ kind: "filters", others: 5 });
  expect(obstacleFor("zebra", 0, 0)).toEqual({ kind: "text" });
});

test.each([
  [CONTRACT, "contract", `/contract/${CONTRACT}`],
  [ISSUER, "account", `/account/${ISSUER}`],
  [`USDC-${ISSUER}`, "token", `/asset/USDC-${ISSUER}`],
])("%s without a project still has a page of its own", (text, word, path) => {
  expect(obstacleFor(text, 0, 0)).toEqual({ kind: "unowned", word, path });
});

test("half an address and a ledger lead to no page", () => {
  for (const text of [CONTRACT.slice(0, 20), "58000000", ""]) {
    expect(obstacleFor(text, 0, 0)).toEqual({ kind: "text" });
  }
});

test("the title says what is in the way", () => {
  const titles = [
    obstacleFor("lend", 1, 1),
    obstacleFor("lend", 0, 1),
    obstacleFor(CONTRACT, 0, 0),
    obstacleFor("zebra", 0, 0),
  ].map((obstacle) => titleOf(obstacle, "DeFi"));
  expect(titles).toEqual([
    "Nothing in DeFi matches",
    "Nothing matches with these filters",
    "No project in the list has this contract",
    "No project matches",
  ]);
});
