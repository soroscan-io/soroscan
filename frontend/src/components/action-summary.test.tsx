import { cleanup, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { ActionSummary } from "./action-summary";
import { presentOperation, type PrimaryOp } from "@/lib/activity";
import { Brief } from "@/lib/brief";
import { MAX_AMOUNT } from "@/lib/format";
import type { OperationRecord } from "@/lib/horizon/client";
import type { PastTransaction } from "@/lib/indexer/client";
import { USDC } from "@/lib/market";
import { presentPast } from "@/lib/past";
import { renderInApp } from "@/test-app";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const G2 = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";

function sentenceOf(
  op: Partial<OperationRecord>,
  options?: { isBrief?: boolean; opCount?: number },
): string {
  const record: OperationRecord = {
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    source_account: G1,
    type: "payment",
    ...op,
  };
  return read(presentOperation(record), options);
}

function read(op: PrimaryOp, { isBrief = false, opCount = 1 } = {}): string {
  renderInApp(
    <Brief value={isBrief}>
      <ActionSummary op={op} opCount={opCount} />
    </Brief>,
  );
  // the sentence renders as flex pieces, so the readable form is the
  // visible text joined by spaces, without the icon chips' letters
  const clone = screen.getByRole("paragraph").cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll('[aria-hidden="true"]')
    .forEach((node) => node.remove());
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent?.trim();
    if (text) parts.push(text);
  }
  return parts.join(" ");
}

/** The accounts a sentence names, which its text leaves out. */
function linkedAddresses(): string[] {
  return screen
    .getAllByRole("link")
    .map((link) => link.getAttribute("href")?.split("/account/")[1])
    .filter((address) => address !== undefined);
}

test("a swap says what went in and what came out", () => {
  expect(
    sentenceOf({
      type: "path_payment_strict_send",
      from: G1,
      to: G1,
      source_amount: "5.0000000",
      source_asset_type: "native",
      amount: "0.8488837",
      asset_type: "credit_alphanum4",
      asset_code: "PYUSD",
      path: [{ asset_type: "credit_alphanum4", asset_code: "USDC" }],
    }),
  ).toContain(
    "swapped 5 XLM stellar.org for 0.84888 PYUSD through 1 other token",
  );
});

test("a conversion that lands on somebody else names them", () => {
  expect(
    sentenceOf({
      type: "path_payment_strict_receive",
      from: G1,
      to: G2,
      source_amount: "5.0000000",
      source_asset_type: "native",
      amount: "1.0000000",
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
    }),
  ).toContain("swapped 5 XLM stellar.org for 1 USDC to");
});

test("two assets that share a code but not an issuer are swapped", () => {
  expect(
    sentenceOf({
      type: "path_payment_strict_send",
      from: G1,
      to: G1,
      source_amount: "5.0000000",
      source_asset_type: "credit_alphanum4",
      source_asset_code: "USDC",
      source_asset_issuer: G1,
      amount: "4.0000000",
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: G2,
    }),
  ).toMatch(/swapped 5 USDC G\S+ for 4 USDC G/);
});

test("a trade that comes back as what it was went in a circle", () => {
  expect(
    sentenceOf({
      type: "path_payment_strict_send",
      from: G1,
      to: G1,
      source_amount: "5.0000000",
      source_asset_type: "native",
      amount: "5.0100000",
      asset_type: "native",
      path: [{ asset_type: "credit_alphanum4", asset_code: "USDC" }],
    }),
  ).toContain(
    "traded 5 XLM stellar.org in a circle through 1 other token and got 5.01 XLM stellar.org back",
  );
});

test("a path payment in one asset is still a payment", () => {
  // same asset on both sides converts nothing, whatever route it took
  expect(
    sentenceOf({
      type: "path_payment_strict_send",
      from: G1,
      to: G2,
      source_amount: "5.0000000",
      source_asset_type: "native",
      amount: "5.0000000",
      asset_type: "native",
    }),
  ).toContain("sent 5 XLM stellar.org to");
});

test("a trustline says the asset, the issuer, and the ceiling", () => {
  expect(
    sentenceOf({
      type: "change_trust",
      trustor: G1,
      trustee: G2,
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      limit: "1000.0000000",
    }),
  ).toContain("trusted USDC up to 1,000");
});

test("the highest ceiling there is limits nothing, so it is not said", () => {
  expect(
    sentenceOf({
      type: "change_trust",
      trustor: G1,
      trustee: G2,
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      limit: MAX_AMOUNT,
    }),
  ).toMatch(/trusted USDC from$/);
});

test("in a list to glance at a sentence keeps only what happened", () => {
  const circle = {
    type: "path_payment_strict_send",
    from: G1,
    to: G1,
    source_amount: "12345.6789012",
    source_asset_type: "native",
    amount: "12349.0000000",
    asset_type: "native",
    path: [{ asset_type: "credit_alphanum4", asset_code: "USDC" }],
  };
  expect(sentenceOf(circle, { isBrief: true })).toBe(
    "turned 12,345 XLM into 12,349 XLM",
  );
  cleanup();
  expect(
    sentenceOf(
      {
        ...circle,
        transaction_successful: false,
        destination_min: "12349.0000000",
      },
      { isBrief: true, opCount: 3 },
    ),
  ).toBe("tried to turn 12,345 XLM into at least 12,349 XLM and 2 more");
  cleanup();
  expect(
    sentenceOf(
      {
        type: "manage_sell_offer",
        amount: "26.5395094",
        price: "362.9500581",
        selling_asset_type: "native",
        buying_asset_type: "credit_alphanum4",
        buying_asset_code: "LMX",
      },
      { isBrief: true },
    ),
  ).toBe("offered 26.53 XLM for LMX");
});

test("a short list says who issued a token, unless everybody knows it", () => {
  const payment = {
    type: "payment",
    to: G2,
    amount: "16.2000000",
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
  };
  const issuedBy = (asset_issuer?: string) => {
    cleanup();
    return sentenceOf({ ...payment, asset_issuer }, { isBrief: true });
  };

  expect(issuedBy(USDC.issuer)).toBe("sent 16.2 USDC to");
  expect(issuedBy(G1)).toBe("sent 16.2 USDC GADQ...OZPI to");
});

test("a zero ceiling reads as retiring the line, not as trusting zero", () => {
  const retired = {
    type: "change_trust",
    trustor: G1,
    trustee: G2,
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    limit: "0.0000000",
  };
  expect(sentenceOf(retired)).toContain("removed the USDC trustline issued by");
  cleanup();
  expect(sentenceOf(retired, { isBrief: true })).toContain(
    "removed the USDC trustline",
  );
});

test("a pool share trustline has no issuer to name", () => {
  expect(
    sentenceOf({
      type: "change_trust",
      trustor: G1,
      asset_type: "liquidity_pool_shares",
      limit: "1000.0000000",
    }),
  ).toContain("trusted a pool share up to 1,000");
});

test("a sell offer names both sides and the rate", () => {
  expect(
    sentenceOf({
      type: "manage_sell_offer",
      amount: "26.5395094",
      price: "362.9500581",
      selling_asset_type: "native",
      buying_asset_type: "credit_alphanum4",
      buying_asset_code: "LMX",
    }),
  ).toContain("offered 26.5395 XLM stellar.org for LMX at 362.95005");
});

test("a buy offer reads from the buyer's side", () => {
  expect(
    sentenceOf({
      type: "manage_buy_offer",
      amount: "100.0000000",
      price: "0.5000000",
      buying_asset_type: "credit_alphanum4",
      buying_asset_code: "USDC",
      selling_asset_type: "native",
    }),
  ).toContain("offered to buy 100 USDC with XLM stellar.org at 0.5");
});

test("an offer of nothing is one that was withdrawn", () => {
  const sides = {
    amount: "0.0000000",
    price: "2147483647.0000000",
    selling_asset_type: "native",
    buying_asset_type: "credit_alphanum4",
    buying_asset_code: "LMX",
  };
  expect(sentenceOf({ ...sides, type: "manage_sell_offer" })).toContain(
    "cancelled its offer of XLM stellar.org for LMX",
  );
  cleanup();
  expect(
    sentenceOf({
      ...sides,
      type: "manage_buy_offer",
      transaction_successful: false,
    }),
  ).toContain("tried to cancel its offer of XLM stellar.org for LMX");
});

test("closing an account says where its money went", () => {
  const merge = { type: "account_merge", account: G1, into: G2 };
  expect(sentenceOf(merge)).toContain(
    "closed its account and gave all its XLM to",
  );
  expect(linkedAddresses()).toEqual([G1, G2]);
  cleanup();
  expect(sentenceOf({ ...merge, transaction_successful: false })).toContain(
    "tried to close its account and give all its XLM to",
  );
});

test("a clawback is told from the side that lost", () => {
  expect(
    sentenceOf({
      type: "clawback",
      from: G2,
      amount: "5.0000000",
      asset_type: "credit_alphanum4",
      asset_code: "ABC",
      asset_issuer: G1,
    }),
  ).toMatch(/^lost 5 ABC .*to its issuer, who took it back$/);
  expect(linkedAddresses()).toEqual([G2]);
});

test("a payment set aside says how much waits", () => {
  expect(
    sentenceOf({
      type: "create_claimable_balance",
      amount: "3.5000000",
      asset: "native",
    }),
  ).toContain("set aside 3.5 XLM stellar.org for somebody to claim");
});

test("sponsorship and permissions name the other side", () => {
  expect(
    sentenceOf({
      type: "begin_sponsoring_future_reserves",
      sponsored_id: G2,
    }),
  ).toContain("began to pay the deposits of");
  expect(linkedAddresses()).toEqual([G1, G2]);
  cleanup();
  expect(
    sentenceOf({
      type: "set_trust_line_flags",
      trustor: G2,
      asset_type: "credit_alphanum4",
      asset_code: "ABC",
      asset_issuer: G1,
    }),
  ).toMatch(/changed what may do with ABC/);
  expect(linkedAddresses()).toEqual([G1, G2]);
});

test("setting up a contract is not a call", () => {
  const setup = (kind: string) => ({
    type: "invoke_host_function",
    function: `HostFunctionTypeHostFunctionType${kind}`,
  });
  expect(sentenceOf(setup("CreateContractV2"))).toContain(
    "created a new contract",
  );
  cleanup();
  expect(sentenceOf(setup("UploadContractWasm"))).toContain(
    "uploaded contract code",
  );
});

test("an operation nobody described still says its kind", () => {
  expect(sentenceOf({ type: "inflation" })).toContain("performed inflation");
  cleanup();
  expect(sentenceOf({ type: "bump_sequence" })).toContain(
    "raised its sequence number",
  );
});

test("a failed transaction only tried", () => {
  expect(
    sentenceOf({
      transaction_successful: false,
      from: G1,
      to: G2,
      amount: "40.0000000",
      asset_type: "native",
    }),
  ).toMatch(/tried to send 40 XLM .*to/);
});

test("a failed swap shows the limits its sender set, not the zero that moved", () => {
  const swap = {
    transaction_successful: false,
    from: G1,
    to: G1,
    source_asset_type: "native",
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: G2,
  };
  expect(
    sentenceOf({
      ...swap,
      type: "path_payment_strict_send",
      source_amount: "5.0000000",
      amount: "0.0000000",
      destination_min: "0.8400000",
    }),
  ).toMatch(/tried to swap 5 XLM .*for at least 0.84 USDC/);
  cleanup();
  expect(
    sentenceOf({
      ...swap,
      type: "path_payment_strict_receive",
      source_amount: "0.0000000",
      source_max: "6.0000000",
      amount: "0.8400000",
    }),
  ).toMatch(/tried to swap up to 6 XLM .*for 0.84 USDC/);
});

const ABC = `ABC-${G2}`;
const CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

function pastSentenceOf(past: Partial<PastTransaction>): string {
  return read(
    presentPast({
      ledger: 38115806,
      place: 122,
      closedAt: "2021-11-04T09:12:41Z",
      succeeded: true,
      kind: "payment",
      operations: 1,
      source: G1,
      ...past,
    }),
  );
}

const ONE = "10000000";

test.each<[string, Partial<PastTransaction>, string]>([
  [
    "a payment",
    { other: G2, sent: { token: "XLM", amount: "1234567890001" } },
    "sent 123,456.789 XLM stellar.org to",
  ],
  [
    "a swap",
    {
      kind: "path_payment",
      other: G1,
      sent: { token: "XLM", amount: "50000000" },
      received: { token: ABC, amount: "1" },
    },
    "swapped 5 XLM stellar.org for 0.0000001 ABC GAEQ...SH7S",
  ],
  [
    "a conversion for somebody else",
    {
      kind: "path_payment",
      other: G2,
      sent: { token: ABC, amount: ONE },
      received: { token: "XLM", amount: ONE },
    },
    "swapped 1 ABC GAEQ...SH7S for 1 XLM stellar.org to",
  ],
  [
    "a trip around the market",
    {
      kind: "path_payment",
      other: G1,
      sent: { token: "XLM", amount: "50000000" },
      received: { token: "XLM", amount: "50100000" },
    },
    "traded 5 XLM stellar.org in a circle and got 5.01 XLM stellar.org back",
  ],
  [
    "a trade",
    {
      kind: "offer",
      other: G2,
      sent: { token: ABC, amount: "30000000" },
      received: { token: "XLM", amount: "70000000" },
    },
    "traded 3 ABC GAEQ...SH7S for 7 XLM stellar.org",
  ],
  ["an offer that nobody took", { kind: "offer" }, "changed its DEX offers"],
  [
    "a trustline",
    {
      kind: "change_trust",
      other: G2,
      sent: { token: ABC, amount: "9223372036854775807" },
    },
    "trusted ABC GAEQ...SH7S from",
  ],
  [
    "a trustline that is given up",
    { kind: "change_trust", other: G2, sent: { token: ABC, amount: "0" } },
    "removed the ABC GAEQ...SH7S trustline issued by",
  ],
  [
    "a trustline for a pool, of which the limit is not known",
    {
      kind: "change_trust",
      other: "LA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUPUI",
    },
    "changed a trustline",
  ],
  [
    "a merge",
    { kind: "account_merge", other: G2, sent: { token: "XLM", amount: ONE } },
    "closed its account and gave all its XLM to",
  ],
  [
    "a new account",
    { kind: "create_account", other: G2, sent: { token: "XLM", amount: ONE } },
    "created account with 1 XLM stellar.org",
  ],
  [
    "a payout of inflation",
    { kind: "inflation", sent: { token: "XLM", amount: "18732215000000" } },
    "started the weekly payout of 1,873,221.5 XLM stellar.org",
  ],
  [
    "a payment to claim",
    {
      kind: "create_claimable_balance",
      other: G2,
      sent: { token: ABC, amount: ONE },
    },
    "set aside 1 ABC GAEQ...SH7S for somebody to claim",
  ],
  [
    "a claim",
    { kind: "claim_claimable_balance", received: { token: ABC, amount: ONE } },
    "claimed 1 ABC GAEQ...SH7S that was waiting",
  ],
  [
    "a clawback",
    { kind: "clawback", other: G2, received: { token: ABC, amount: ONE } },
    "lost 1 ABC GAEQ...SH7S to its issuer, who took it back",
  ],
  [
    "a clawback of what nobody had claimed",
    { kind: "clawback", received: { token: ABC, amount: ONE } },
    "took back 1 ABC GAEQ...SH7S that was waiting",
  ],
  [
    "a deposit into a pool",
    {
      kind: "pool_deposit",
      other: "LA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUPUI",
      sent: { token: "XLM", amount: ONE },
      received: { token: ABC, amount: "20000000" },
    },
    "added 1 XLM stellar.org and 2 ABC GAEQ...SH7S to a liquidity pool",
  ],
  [
    "a withdrawal from a pool",
    {
      kind: "pool_withdraw",
      sent: { token: "XLM", amount: ONE },
      received: { token: ABC, amount: "20000000" },
    },
    "took 1 XLM stellar.org and 2 ABC GAEQ...SH7S out of a liquidity pool",
  ],
  [
    "a new contract",
    { kind: "create_contract", other: CONTRACT },
    "created the contract",
  ],
  [
    "somebody who pays the deposits of another one",
    { kind: "sponsoring", other: G2 },
    "began to pay the deposits of",
  ],
  ["settings", { kind: "set_options" }, "changed the settings of its account"],
  [
    "a kind that came up later",
    { kind: "plant_a_tree" },
    "performed plant a tree",
  ],
])("the index tells of %s", (_, past, sentence) => {
  expect(pastSentenceOf(past)).toBe(sentence);
});

test.each<[string, Partial<PastTransaction>, string]>([
  [
    "a swap that had no price",
    {
      kind: "path_payment",
      other: G1,
      sent: { token: "XLM", amount: ONE },
      received: { token: ABC },
    },
    "tried to swap 1 XLM stellar.org for ABC GAEQ...SH7S",
  ],
  [
    "a round trip that did not pay",
    {
      kind: "path_payment",
      other: G1,
      sent: { token: "XLM", amount: ONE },
      received: { token: "XLM" },
    },
    "tried to trade 1 XLM stellar.org in a circle",
  ],
  [
    "a converted payment of the same token",
    {
      kind: "path_payment",
      other: G2,
      sent: { token: "XLM", amount: ONE },
      received: { token: "XLM" },
    },
    "tried to send 1 XLM stellar.org to",
  ],
  [
    "a payment in a token that cannot exist",
    { other: G2, sent: { token: "\ufffd\ufffd-nobody", amount: ONE } },
    "tried to send a payment",
  ],
  [
    "a deposit",
    { kind: "pool_deposit" },
    "tried to add tokens to a liquidity pool",
  ],
  ["an offer", { kind: "offer" }, "tried to change its DEX offers"],
])("the index tells of %s, which failed", (_, past, sentence) => {
  expect(pastSentenceOf({ ...past, succeeded: false })).toBe(sentence);
});
