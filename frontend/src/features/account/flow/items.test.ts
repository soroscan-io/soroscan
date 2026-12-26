import { expect, test } from "vitest";
import { itemsOf, SHOW_MORE } from "./items";
import type { Branch } from "./use-branches";
import type { Party } from "@/lib/flow/parties";
import type { Payments } from "@/lib/flow/queries";
import { START, type Step } from "@/lib/flow/trail";

const party = (address: string): Party => ({
  address,
  asset: "XLM",
  total: 1n,
  otherTotal: 1n,
  share: 0.1,
  transfers: [],
});

const PAYMENTS: Payments = {
  transfers: [],
  count: 200,
  first: { id: "1", at: "2026-01-01T00:00:00Z" },
  last: { id: "2", at: "2026-03-01T00:00:00Z" },
  hasMore: false,
};

function branch(more: Partial<Branch> = {}): Branch {
  return {
    key: "out",
    parent: START,
    side: "out",
    depth: 1,
    address: "me",
    asset: "XLM",
    parties: [],
    payments: PAYMENTS,
    isError: false,
    isReadingMore: false,
    reload: () => {},
    ...more,
  };
}

const step = (address: string, parent = START): Step => ({
  address,
  side: "out",
  parent,
  since: "1",
  asset: "XLM",
});

const kinds = (of: Branch, steps: Step[] = []) =>
  itemsOf(of, steps, 2).map((item) =>
    item.kind === "party" ? item.party.address : item.kind,
  );

test("the largest parties are shown first, the others when asked for", () => {
  const parties = Array.from("abcdefghijklmno", party);
  expect(kinds(branch({ parties }))).toEqual(["a", "b", "show-more"]);
  expect(kinds(branch({ parties, shown: 2 + SHOW_MORE }))).toHaveLength(13);
  expect(kinds(branch({ parties, shown: 99 }))).toHaveLength(15);
});

test("an open account stays in view, even when it is not among the payments", () => {
  const parties = Array.from("abcd", party);
  const steps = [step("d"), step("from the link"), step("elsewhere", 0)];
  expect(kinds(branch({ parties }), steps)).toEqual([
    "a",
    "b",
    "d",
    "from the link",
    "show-more",
  ]);
  const items = itemsOf(branch({ parties }), steps, 2);
  expect(
    items.flatMap((item) => (item.kind === "party" ? [item.step] : [])),
  ).toEqual([undefined, undefined, 0, 1]);
});

test("a branch without parties says why", () => {
  expect(kinds(branch())).toEqual(["empty"]);
  expect(kinds(branch({ payments: undefined }))).toEqual([
    "loading",
    "loading",
    "loading",
  ]);
  expect(kinds(branch({ payments: undefined, isError: true }))).toEqual([
    "error",
  ]);
  expect(kinds(branch({ end: "exchange", parties: [party("a")] }))).toEqual([
    "end",
  ]);
});

test("one hop on, a busy account is called busy, and more can be read", () => {
  const busy = {
    ...PAYMENTS,
    last: { id: "2", at: "2026-01-01T00:05:00Z" },
    hasMore: true,
  };
  const parties = [party("a")];
  expect(kinds(branch({ parent: 0, parties, payments: busy }))).toEqual([
    "busy",
    "a",
    "read-more",
  ]);
  expect(kinds(branch({ parties, payments: busy }))).toEqual(["a"]);
});

test("every card has an id of its own and a height", () => {
  const parties = Array.from("abcdef", party);
  const items = itemsOf(
    branch({ parent: 0, parties, payments: { ...PAYMENTS, hasMore: true } }),
    [],
    2,
  );
  expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
  expect(items.every((item) => item.height > 0)).toBe(true);
});
