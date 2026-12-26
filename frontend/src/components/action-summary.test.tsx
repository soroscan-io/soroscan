import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { ActionSummary } from "./action-summary";
import { TooltipProvider } from "./ui/tooltip";
import { presentOperation } from "@/lib/activity";
import type { OperationRecord } from "@/lib/horizon/client";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const G2 = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";

// an address inside the sentence links and carries a tooltip, so the
// providers the app mounts at the root have to be here too
function sentenceOf(op: Partial<OperationRecord>): string {
  const record: OperationRecord = {
    id: "1",
    paging_token: "1",
    transaction_hash: "abc",
    source_account: G1,
    type: "payment",
    ...op,
  };
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TooltipProvider>
          <ActionSummary op={presentOperation(record)} />
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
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
  ).toContain("swapped 5 XLM stellar.org for 0.84888 PYUSD via 1 hop");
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

test("a zero ceiling reads as retiring the line, not as trusting zero", () => {
  expect(
    sentenceOf({
      type: "change_trust",
      trustor: G1,
      trustee: G2,
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      limit: "0",
    }),
  ).toContain("removed the USDC trustline issued by");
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

test("an operation with nothing decodable still says its kind", () => {
  expect(sentenceOf({ type: "bump_sequence" })).toContain(
    "performed bump sequence",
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
