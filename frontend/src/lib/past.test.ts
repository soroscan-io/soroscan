import { expect, test } from "vitest";
import type { PastTransaction } from "./indexer/client";
import { assetOf, isContractToken, pastMovements, presentPast } from "./past";

const ME = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const YOU = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC = `USDC-${ISSUER}`;

function past(overrides: Partial<PastTransaction>): PastTransaction {
  return {
    ledger: 38115806,
    place: 122,
    closedAt: "2021-11-04T09:12:41Z",
    succeeded: true,
    kind: "payment",
    operations: 1,
    source: ME,
    ...overrides,
  };
}

test("a token is XLM, an asset with its issuer, or kept by a contract", () => {
  expect(assetOf("XLM")).toEqual({ code: "XLM" });
  expect(assetOf(USDC)).toEqual({ code: "USDC", issuer: ISSUER });
  // not the coin of the network, only something with its name
  expect(assetOf(`XLM-${ISSUER}`)).toEqual({ code: "XLM", issuer: ISSUER });
  expect(assetOf(CONTRACT)).toBeUndefined();
});

test("only a contract keeps a token of its own", () => {
  expect(isContractToken(CONTRACT)).toBe(true);
  for (const token of ["XLM", USDC, ISSUER, CONTRACT.slice(1), ""]) {
    expect(isContractToken(token), token).toBe(false);
  }
});

test("a name that no asset can have is none", () => {
  for (const token of [
    "",
    "-",
    "USDC",
    `-${ISSUER}`,
    `THIRTEENCHARS-${ISSUER}`,
    `USDC-${CONTRACT}`,
    "USDC-GNOBODY",
  ]) {
    expect(assetOf(token), token).toBeUndefined();
  }
});

test.each<[string, Partial<PastTransaction>, string]>([
  ["payment", {}, "Payment"],
  [
    "path_payment",
    {
      sent: { token: "XLM", amount: "1" },
      received: { token: USDC, amount: "1" },
    },
    "Swap",
  ],
  [
    "path_payment",
    {
      sent: { token: "XLM", amount: "1" },
      received: { token: "XLM", amount: "1" },
    },
    "Path payment",
  ],
  ["offer", {}, "DEX offer"],
  ["pool_deposit", {}, "LP deposit"],
  ["contract_call", {}, "Contract call"],
  ["create_contract", {}, "New contract"],
  ["upload_code", {}, "Upload code"],
  ["extend", {}, "Extend TTL"],
  ["restore", {}, "Restore data"],
  ["sponsoring", {}, "Sponsorship"],
  ["revoke", {}, "Sponsorship"],
  ["claim_claimable_balance", {}, "Claim balance"],
  ["plant_a_tree", {}, "plant a tree"],
])("%s has the tag that it has in the newest history", (kind, more, label) => {
  expect(presentPast(past({ kind, ...more })).label).toBe(label);
});

test("a failed one is told as a try", () => {
  expect(presentPast(past({})).failed).toBeUndefined();
  expect(presentPast(past({ succeeded: false })).failed).toBe(true);
});

/** What came and went, like "-5 XLM". */
function moved(
  overrides: Partial<PastTransaction>,
  account = ME,
): string[] | undefined {
  return pastMovements(past(overrides), account)?.map(
    ({ stroops, assetCode, assetIssuer }) =>
      `${stroops} ${assetCode}${assetIssuer ? "*" : ""}`,
  );
}

const FIVE = { token: "XLM", amount: "5" };
const SEVEN = { token: USDC, amount: "7" };

test("a payment leaves one side and reaches the other", () => {
  for (const kind of ["payment", "create_account", "account_merge"]) {
    const payment = { kind, other: YOU, sent: FIVE };
    expect(moved(payment), kind).toEqual(["-5 XLM"]);
    expect(moved(payment, YOU), kind).toEqual(["5 XLM"]);
    // it only paid the fee
    expect(moved(payment, ISSUER), kind).toEqual([]);
  }
  expect(moved({ other: ME, sent: FIVE })).toEqual([]);
});

test("a converted payment arrives as something else", () => {
  const swap = { kind: "path_payment", sent: FIVE, received: SEVEN };
  expect(moved({ ...swap, other: YOU })).toEqual(["-5 XLM"]);
  expect(moved({ ...swap, other: YOU }, YOU)).toEqual(["7 USDC*"]);
  expect(moved({ ...swap, other: ME })).toEqual(["-5 XLM", "7 USDC*"]);
});

test("other kinds move what they name", () => {
  const both = { sent: FIVE, received: SEVEN };
  expect(moved({ kind: "offer", other: YOU, ...both })).toEqual([
    "-5 XLM",
    "7 USDC*",
  ]);
  expect(moved({ kind: "pool_deposit", ...both })).toEqual([
    "-5 XLM",
    "-7 USDC*",
  ]);
  expect(moved({ kind: "pool_withdraw", ...both })).toEqual([
    "5 XLM",
    "7 USDC*",
  ]);
  expect(moved({ kind: "create_claimable_balance", sent: FIVE })).toEqual([
    "-5 XLM",
  ]);
  expect(moved({ kind: "claim_claimable_balance", received: SEVEN })).toEqual([
    "7 USDC*",
  ]);
  const clawback = { kind: "clawback", source: ISSUER, other: ME };
  expect(moved({ ...clawback, received: SEVEN })).toEqual(["-7 USDC*"]);
});

test("a limit is no money", () => {
  const trust = { kind: "change_trust", other: ISSUER, sent: SEVEN };
  expect(moved(trust)).toEqual([]);
  expect(moved(trust, ISSUER)).toEqual([]);
});

test("nothing moved in what failed", () => {
  expect(moved({ succeeded: false, operations: 100, sent: FIVE })).toEqual([]);
  expect(moved({ succeeded: false, kind: "contract_call" }, YOU)).toEqual([]);
});

test("a row is no total where there can be more", () => {
  const [other, both] = [YOU, { sent: FIVE, received: SEVEN }];
  // one operation of many is told
  expect(moved({ operations: 2, other, sent: FIVE })).toBeUndefined();
  // offers of others filled it, and those are not named
  expect(moved({ kind: "offer", other, ...both }, YOU)).toBeUndefined();
  expect(moved({ kind: "path_payment", ...both }, YOU)).toBeUndefined();
  // whoever signed it can be somebody else than who sent it
  expect(moved({ kind: "contract_call", sent: FIVE })).toBeUndefined();
  expect(moved({ kind: "contract_call" }, YOU)).toBeUndefined();
  // everybody with enough votes got a part of it
  expect(moved({ kind: "inflation", sent: FIVE }, YOU)).toBeUndefined();
  expect(moved({ kind: "create_contract" })).toBeUndefined();
  expect(moved({ kind: "plant_a_tree" })).toBeUndefined();
});

test("a call and an offer without any sides moved nothing for their sender", () => {
  expect(moved({ kind: "contract_call", other: CONTRACT })).toEqual([]);
  expect(moved({ kind: "offer" })).toEqual([]);
  expect(moved({ kind: "offer" }, YOU)).toEqual([]);
});
