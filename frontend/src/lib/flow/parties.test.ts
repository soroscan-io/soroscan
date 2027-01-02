import { expect, test } from "vitest";
import { assetsOf, joinTrades, partiesOf } from "./parties";
import type { Transfer } from "./transfers";

let next = 0;

function pay(
  from: string,
  to: string,
  sent: [bigint, string],
  received = sent,
  id = String(next++),
): Transfer {
  return {
    id,
    txHash: "",
    at: "",
    from,
    to,
    sent: { stroops: sent[0], asset: sent[1] },
    received: { stroops: received[0], asset: received[1] },
  };
}

test("payments to the same address add up, and the largest total leads", () => {
  const parties = partiesOf(
    [
      pay("me", "shop", [30n, "XLM"]),
      pay("me", "friend", [60n, "XLM"]),
      pay("me", "shop", [10n, "XLM"]),
      pay("boss", "me", [500n, "XLM"]),
      pay("me", "shop", [999n, "USDC"]),
    ],
    "me",
    "out",
    "XLM",
  );
  expect(
    parties.map(({ address, total, share, transfers, count }) => [
      address,
      total,
      share,
      count === transfers?.length && count,
    ]),
  ).toEqual([
    ["friend", 60n, 0.6, 1],
    ["shop", 40n, 0.4, 2],
  ]);
});

test("money that arrived as another asset is listed on its own", () => {
  const payments = [
    pay("me", "shop", [30n, "XLM"], [5n, "USDC"]),
    pay("me", "shop", [10n, "XLM"]),
  ];
  expect(partiesOf(payments, "me", "out", "XLM")).toMatchObject([
    { address: "shop", asset: "USDC", total: 30n, otherTotal: 5n, share: 0.75 },
    { address: "shop", asset: "XLM", total: 10n, otherTotal: 10n },
  ]);
  expect(partiesOf(payments, "shop", "in", "USDC")).toMatchObject([
    { address: "me", asset: "XLM", total: 5n, otherTotal: 30n, share: 1 },
  ]);
  expect(partiesOf(payments, "me", "out", "USDC")).toEqual([]);
});

test("an account that trades its own money goes on with the other asset", () => {
  const trade = pay("me", "me", [30n, "XLM"], [5n, "USDC"]);
  expect(partiesOf([trade], "me", "out", "XLM")).toMatchObject([
    { address: "me", asset: "USDC", total: 30n, otherTotal: 5n },
  ]);
  expect(partiesOf([trade], "me", "in", "USDC")).toMatchObject([
    { address: "me", asset: "XLM", total: 5n, otherTotal: 30n },
  ]);
  expect(assetsOf([trade], "me")).toEqual(["XLM", "USDC"]);
});

test("money sent to itself in the same asset went nowhere", () => {
  const nothing = pay("me", "me", [30n, "XLM"]);
  expect(partiesOf([nothing], "me", "out", "XLM")).toEqual([]);
  expect(assetsOf([nothing], "me")).toEqual([]);
});

test("a contract call that gives one asset for another is one trade", () => {
  const trade = [
    pay("me", "pool", [30n, "XLM"], undefined, "7"),
    pay("pool", "other pool", [9n, "EURC"], undefined, "7"),
    pay("pool", "me", [5n, "USDC"], undefined, "7"),
    // what was not needed came back
    pay("pool", "me", [2n, "XLM"], undefined, "7"),
  ];
  const joined = joinTrades([pay("me", "shop", [1n, "XLM"]), ...trade], "me");
  expect(joined).toHaveLength(2);
  expect(joined[1]).toMatchObject({
    id: "7",
    from: "me",
    to: "me",
    sent: { asset: "XLM", stroops: 28n },
    received: { asset: "USDC", stroops: 5n },
  });
});

test("other contract calls keep every payment they made", () => {
  const deposit = [
    pay("me", "pool", [30n, "XLM"], undefined, "7"),
    pay("me", "pool", [5n, "USDC"], undefined, "7"),
  ];
  const batch = [
    pay("me", "a", [1n, "XLM"], undefined, "8"),
    pay("me", "b", [1n, "XLM"], undefined, "8"),
  ];
  const claim = [
    pay("me", "pool", [1n, "LP"], undefined, "9"),
    pay("pool", "me", [30n, "XLM"], undefined, "9"),
    pay("pool", "me", [5n, "USDC"], undefined, "9"),
  ];
  const calls = [...deposit, ...batch, ...claim];
  expect(joinTrades(calls, "me")).toEqual(calls);
});

test("a flood of incoming payments does not hide what the account uses", () => {
  const flood = Array.from({ length: 9 }, () =>
    pay("spammer", "me", [1n, "SPAM"]),
  );
  expect(
    assetsOf(
      [
        ...flood,
        pay("me", "shop", [5n, "USDC"]),
        pay("boss", "me", [5n, "XLM"]),
      ],
      "me",
    ),
  ).toEqual(["USDC", "SPAM", "XLM"]);
});

test("a party knows its first and its last payment, whatever their order", () => {
  // as text "9" would come after "10"
  const payments = ["10", "9", "11"].map((id) =>
    pay("me", "shop", [1n, "XLM"], undefined, id),
  );
  expect(partiesOf(payments, "me", "out", "XLM")[0]).toMatchObject({
    oldest: { id: "9" },
    newest: { id: "11" },
  });
});
