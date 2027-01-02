import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "@/lib/failover";
import {
  assetsIn,
  flowedAt,
  isBusy,
  isFromTable,
  readingQuery,
  stepWanted,
} from "@/lib/flow/reading";
import {
  betweenQuery,
  placeOfOperation,
  readFlow,
  resetTableState,
} from "@/lib/flow/table";
import { START, type Step } from "@/lib/flow/trail";
import { NETWORKS } from "@/lib/network";

const ME = "GCWB3T4MQEGXN6SYLRS35IRQSBA7P5GKYVGXNAJQXM6WIRVIIY6SXDJL";
const SHOP = "GDMKDK7NHW3YFHHGVYBKAEDRO5EJ7OUTSYZNGWDMSXMGNIGGP2BRXPTA";
const TOKEN = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const SINCE = String((66112000n << 32n) + (3n << 12n) + 2n);

beforeEach(() => {
  resetFailoverState();
  resetTableState();
  NETWORKS.mainnet.trailUrls = ["https://table.example"];
});
afterEach(() => {
  NETWORKS.mainnet.trailUrls = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mark = (id: string) => ({
  operation_id: id,
  closed_at: "2026-12-20T10:00:00Z",
});

const body = {
  first_ledger: 2,
  last_ledger: 66175999,
  first_closed_at: "2015-09-30T17:15:54Z",
  last_closed_at: "2026-12-30T10:00:00Z",
  token: "XLM",
  tokens: ["XLM", TOKEN],
  is_complete: true,
  count: 5000,
  oldest: mark("7"),
  newest: mark("99"),
  sent: {
    total: "40000000000000000000",
    count: 4999,
    party_count: 900,
    parties: [
      {
        address: SHOP,
        token: "XLM",
        amount: "30000000000000000000",
        other_amount: "30000000000000000000",
        count: 12,
        oldest: mark("8"),
        newest: mark("98"),
      },
    ],
  },
  received: { total: "0", count: 0, party_count: 0, parties: [] },
};

/** Answers what the table or Horizon is asked, and keeps the questions. */
function answering(answer: (url: URL) => Response) {
  const asked: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    asked.push(url);
    return answer(url);
  });
  return asked;
}

const step = (side: Step["side"]): Step => ({
  address: ME,
  side,
  parent: START,
  since: SINCE,
  asset: "XLM",
});

const read = (wanted: Parameters<typeof readingQuery>[1]) =>
  new QueryClient().fetchQuery(readingQuery("mainnet", wanted));

test("an account is read as a whole, with exact sums", async () => {
  answering(() => Response.json(body));
  const reading = await read({ address: ME, past: {}, pages: 1 });
  const here = { address: ME, asset: "XLM" };
  expect(assetsIn(reading, ME)).toEqual(["XLM"]);
  expect(flowedAt(reading, "out", here)).toMatchObject({
    total: 40000000000000000000n,
    partyCount: 900,
    parties: [{ address: SHOP, share: 0.75, count: 12, oldest: { id: "8" } }],
  });
  expect(isBusy(reading, "out")).toBe(true);
  expect(isBusy(reading, "in")).toBe(false);
  // what is still on screen from before is not taken for something else
  expect(flowedAt(reading, "out", { ...here, asset: "EURC" })).toBeUndefined();
  expect(flowedAt(reading, "out", { ...here, address: SHOP })).toBeUndefined();
});

test("a step asks for what came after the money, or before it, the payment included", async () => {
  const asked = answering(() => Response.json(body));
  await read(stepWanted(step("out"), 1));
  await read(stepWanted(step("in"), 1));
  expect(asked.map((url) => url.search)).toEqual([
    "?from=66112000-2-1&token=XLM",
    "?before=66112000-2-2&token=XLM",
  ]);
  expect(placeOfOperation(String(66112000n << 32n))).toBe("66112000-0-0");
});

const PAYMENT = {
  id: "9",
  type: "payment",
  transaction_hash: "",
  created_at: "2026-12-26T05:53:55Z",
  from: ME,
  to: SHOP,
  asset_type: "native",
  amount: "1.0000000",
};
const horizon = () => Response.json({ _embedded: { records: [PAYMENT] } });

test("without the table, pages of Horizon are read", async () => {
  const asked = answering((url) =>
    url.host === "table.example"
      ? Response.json({ error: "no answer in time" }, { status: 503 })
      : horizon(),
  );
  const reading = await read(stepWanted(step("out"), 1));
  expect(isFromTable(reading)).toBe(false);
  expect(flowedAt(reading, "out", { address: ME, asset: "XLM" })).toMatchObject(
    { total: 10000000n, partyCount: 1, count: 1 },
  );
  expect(asked.at(-1)?.searchParams.get("cursor")).toBe(
    String(BigInt(SINCE) - 1n),
  );
});

test("the table says from when on it knows everything, if not from the start", () => {
  expect(readFlow(ME, body).since).toBeUndefined();
  expect(readFlow(ME, { ...body, first_ledger: 66112000 }).since).toBe(
    body.first_closed_at,
  );
});

test("a token that a contract made itself is not added up", () => {
  const flow = readFlow(ME, { ...body, token: TOKEN });
  expect(flow.out.parties).toEqual([]);
});

test.each([
  ["no side", { ...body, sent: undefined }],
  ["no count", { ...body, count: undefined }],
  [
    "an amount that is no whole number",
    { ...body, sent: { ...body.sent, total: "1.5" } },
  ],
])("an answer with %s is refused", (_, wrong) => {
  expect(() => readFlow(ME, wrong)).toThrow("malformed");
});

const operationIn = (ledger: bigint) => String((ledger << 32n) + 4097n);
const isTable = (url: URL) => url.host === "table.example";

test.each([
  ["newer", operationIn(66176000n)],
  ["older", operationIn(66111999n)],
])(
  "a payment that is %s than the table is read from Horizon",
  async (_, id) => {
    answering((url) =>
      isTable(url)
        ? Response.json({ ...body, first_ledger: 66112000 })
        : horizon(),
    );
    for (const past of [{ from: id }, { before: id }]) {
      const reading = await read({ address: ME, asset: "XLM", past, pages: 1 });
      expect(isFromTable(reading)).toBe(false);
    }
  },
);

test("an account that mostly moved a token of a contract starts with one that is followed", async () => {
  const asked = answering((url) =>
    Response.json({
      ...body,
      token: url.searchParams.get("token") ?? TOKEN,
      tokens: [TOKEN, "XLM"],
    }),
  );
  const reading = await read({ address: ME, past: {}, pages: 1 });
  expect(
    flowedAt(reading, "out", { address: ME, asset: "XLM" })?.parties,
  ).toHaveLength(1);
  expect(asked.map((url) => url.search)).toEqual(["", "?token=XLM"]);
});

test("a table that failed is left alone for a minute", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const asked = answering((url) =>
    isTable(url) ? new Response("", { status: 503 }) : horizon(),
  );
  const tables = () => asked.filter(isTable).length;
  await read(stepWanted(step("out"), 1));
  await read(stepWanted(step("in"), 1));
  expect(tables()).toBe(1);
  now.mockReturnValue(1_060_000);
  await read(stepWanted(step("out"), 1));
  expect(tables()).toBe(2);
});

test("a table that does not answer is waited for three seconds", async () => {
  const waits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    waits.push(milliseconds);
    return timeout(milliseconds === 3000 ? 1 : milliseconds);
  });
  vi.stubGlobal("fetch", (input: string, { signal }: RequestInit) =>
    isTable(new URL(input))
      ? new Promise((_, reject) =>
          signal!.addEventListener("abort", () => reject(signal!.reason)),
        )
      : Promise.resolve(horizon()),
  );
  const reading = await read(stepWanted(step("out"), 1));
  expect(isFromTable(reading)).toBe(false);
  expect(waits[0]).toBe(3000);
});

test("a part of the past ends with its newest payment, not with the table", async () => {
  answering(() => Response.json(body));
  const before = operationIn(66150000n);
  const known = async (past: { before?: string }) => {
    const reading = await read({ address: ME, asset: "XLM", past, pages: 1 });
    return isFromTable(reading) && reading.until;
  };
  expect(await known({ before })).toBe(body.newest.closed_at);
  expect(await known({})).toBe(body.last_closed_at);
});

test("the payments behind a card say when not all could be looked through", async () => {
  const payments = { payments: [], is_complete: false };
  const between = {
    address: ME,
    side: "out" as const,
    asset: "XLM",
    party: { address: SHOP, asset: "XLM" },
    past: {},
  };
  const ask = () =>
    new QueryClient().fetchQuery({
      ...betweenQuery("mainnet", between),
      retry: false,
    });
  answering(() => Response.json(payments));
  expect(await ask()).toEqual({ transfers: [], isComplete: false });
  answering(() => Response.json({ payments: [] }));
  await expect(ask()).rejects.toThrow("malformed");
});
