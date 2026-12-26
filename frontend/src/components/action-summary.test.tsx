import { cleanup, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { ActionSummary } from "./action-summary";
import { presentOperation } from "@/lib/activity";
import { Brief } from "@/lib/brief";
import { MAX_AMOUNT } from "@/lib/format";
import type { OperationRecord } from "@/lib/horizon/client";
import { USDC } from "@/lib/market";
import { renderInApp } from "@/test-app";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const G2 = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";

function sentenceOf(
  op: Partial<OperationRecord>,
  { isBrief = false, opCount = 1 } = {},
): string {
  const record: OperationRecord = {
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    source_account: G1,
    type: "payment",
    ...op,
  };
  renderInApp(
    <Brief value={isBrief}>
      <ActionSummary op={presentOperation(record)} opCount={opCount} />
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
