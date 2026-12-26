import { expect, test } from "vitest";
import {
  followPath,
  MAX_PAGES,
  readTrail,
  writeTrail,
  type TrailState,
} from "./link";
import { START } from "./trail";
import type { OperationRecord } from "@/lib/horizon/client";

const B = "G" + "B".repeat(55);
const USDC = `USDC-${B}`;

const read = (query: string) => readTrail(new URLSearchParams(query));

test("a url carries everything the money flow shows", () => {
  const state: TrailState = {
    asset: USDC,
    until: "284302388041949185",
    pages: 3,
    steps: [
      { address: B, side: "out", parent: START, since: "7", asset: "XLM" },
      { address: B, side: "in", parent: START, since: "8", asset: USDC },
    ],
  };
  const params = writeTrail(new URLSearchParams("tab=flow"), state);
  expect(params.get("tab")).toBe("flow");
  expect(readTrail(new URLSearchParams(params.toString()))).toEqual(state);
});

test("a state without anything special leaves the url clean", () => {
  const before = new URLSearchParams("tab=flow&until=5&pages=2&trail=x");
  const params = writeTrail(before, { pages: 1, steps: [] });
  expect(params.toString()).toBe("tab=flow");
});

test("a broken url reads as the start of a trail", () => {
  const fresh = { asset: undefined, until: undefined, pages: 1, steps: [] };
  expect(read("")).toEqual(fresh);
  expect(read("asset=USDC&until=soon&pages=-4&trail=0oXYZ")).toEqual(fresh);
  expect(read("pages=0").pages).toBe(1);
  expect(read("pages=99").pages).toBe(MAX_PAGES);
});

const A = "G" + "A".repeat(55);
const CONTRACT = "C" + "A".repeat(55);

function follow(record: object) {
  const path = followPath({
    id: "284302388041949185",
    source_account: A,
    ...record,
  } as OperationRecord);
  if (path === undefined) {
    return undefined;
  }
  const url = new URL(path, "https://soroscan.io");
  return { page: url.pathname, ...readTrail(url.searchParams) };
}

test("a payment can be followed from its own transaction", () => {
  const payment = {
    type: "payment",
    from: A,
    to: B,
    amount: "5.0000000",
    asset_type: "native",
  };
  expect(follow(payment)).toMatchObject({
    page: `/account/${A}`,
    asset: "XLM",
    until: "284302388041949186",
    steps: [{ address: B, side: "out", since: "284302388041949185" }],
  });
  expect(follow({ ...payment, type: "change_trust" })).toBeUndefined();
});

test("a contract call can be followed when an account paid", () => {
  const call = (...changes: Array<[string, string, object]>) => ({
    type: "invoke_host_function",
    asset_balance_changes: changes.map(([from, to, asset]) => ({
      type: "transfer",
      from,
      to,
      amount: "5.0000000",
      ...asset,
    })),
  });
  const xlm = { asset_type: "native" };
  const usdc = {
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: B,
  };
  // a trade goes on with the same account and what it got
  expect(
    follow(call([A, CONTRACT, xlm], [CONTRACT, A, usdc]))?.steps,
  ).toMatchObject([{ address: A, asset: USDC }]);
  expect(follow(call([CONTRACT, A, xlm]))).toBeUndefined();
});
