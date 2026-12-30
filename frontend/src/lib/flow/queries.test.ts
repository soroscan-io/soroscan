import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { isBusy, paymentsQuery, rangeOf, type Payments } from "./queries";
import { START } from "./trail";

const ME = "GCWB3T4MQEGXN6SYLRS35IRQSBA7P5GKYVGXNAJQXM6WIRVIIY6SXDJL";
const CLOSED = "GDMKDK7NHW3YFHHGVYBKAEDRO5EJ7OUTSYZNGWDMSXMGNIGGP2BRXPTA";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Answers payment requests from `pages`, and keeps what was asked for. */
function horizonWith(answer: (url: URL) => unknown[]) {
  const asked: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    asked.push(url);
    return Response.json({ _embedded: { records: answer(url) } });
  });
  return asked;
}

function read(pages = 1): Promise<Payments> {
  const query = paymentsQuery("mainnet", { address: ME, order: "desc", pages });
  return new QueryClient().fetchQuery(query);
}

const payment = (id: bigint, more = {}) => ({
  id: String(id),
  type: "payment",
  transaction_hash: "",
  created_at: "2026-12-26T05:53:55Z",
  from: CLOSED,
  to: ME,
  asset_type: "native",
  amount: "1.0000000",
  ...more,
});

test("what a closed account held is read from its transaction", async () => {
  const merge = {
    id: "284303624992325633",
    type: "account_merge",
    transaction_hash: "e90b19be",
    created_at: "2026-12-26T05:53:55Z",
    account: CLOSED,
    into: ME,
  };
  const result = "AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAAIAAAAAAAAAAAA5LnoAAAAAA==";
  const asked = horizonWith((url) => [
    url.searchParams.has("join")
      ? { ...merge, transaction: { result_xdr: result } }
      : merge,
  ]);
  const { transfers } = await read();
  expect(transfers).toMatchObject([
    { from: CLOSED, to: ME, sent: { asset: "XLM", stroops: 14989800n } },
  ]);
  expect(asked).toHaveLength(2);
});

test("the merge of the account itself is told apart from those into it", async () => {
  const merge = (id: bigint, account: string, into: string) => ({
    ...payment(id),
    type: "account_merge",
    account,
    into,
    created_at: `2026-12-0${id}T00:00:00Z`,
  });
  const into = merge(9n, CLOSED, ME);
  horizonWith(() => [
    into,
    payment(8n),
    merge(7n, ME, CLOSED),
    merge(5n, ME, CLOSED),
  ]);
  await expect(read()).resolves.toMatchObject({
    first: { id: "9" },
    merge: { id: "7", at: "2026-12-07T00:00:00Z" },
  });

  horizonWith(() => [into, payment(8n)]);
  expect((await read()).merge).toBeUndefined();
});

test("reading further goes on after the last payment, until there are no more", async () => {
  const newest = 284303624992325633n;
  const page = Array.from({ length: 200 }, (_, i) =>
    payment(newest - BigInt(i)),
  );
  const last = page[199].id;
  const asked = horizonWith((url) =>
    url.searchParams.get("cursor") === last ? [payment(5n)] : page,
  );

  const first = await read();
  expect(first).toMatchObject({
    count: 200,
    hasMore: true,
    first: { id: String(newest) },
    last: { id: last },
  });

  const all = await read(7);
  expect(all).toMatchObject({ count: 201, hasMore: false, last: { id: "5" } });
  expect(asked.map((url) => url.searchParams.get("cursor"))).toEqual([
    null,
    null,
    last,
  ]);
});

test("the payments of a step start with the one that brought the money", () => {
  const step = { address: ME, parent: START, since: "100", asset: "XLM" };
  expect(rangeOf({ ...step, side: "out" }, 1)).toEqual({
    address: ME,
    order: "asc",
    cursor: "99",
    pages: 1,
  });
  expect(rangeOf({ ...step, side: "in" }, 2)).toEqual({
    address: ME,
    order: "desc",
    cursor: "101",
    pages: 2,
  });
});

test("an account is busy when a page of payments takes less than a day", () => {
  const payments = (from: string, to: string, hasMore = true): Payments => ({
    transfers: [],
    count: 200,
    first: { id: "2", at: from },
    last: { id: "1", at: to },
    hasMore,
  });
  const [noon, dayBefore] = ["2026-12-26T12:00:00Z", "2026-12-25T11:00:00Z"];
  expect(isBusy(payments(noon, "2026-12-26T11:55:00Z"))).toBe(true);
  expect(isBusy(payments("2026-12-26T11:55:00Z", noon))).toBe(true);
  expect(isBusy(payments(noon, dayBefore))).toBe(false);
  expect(isBusy(payments(noon, "2026-12-26T11:55:00Z", false))).toBe(false);
});
