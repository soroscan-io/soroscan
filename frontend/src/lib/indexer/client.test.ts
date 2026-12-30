import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  fetchAccountTransactions,
  fetchAssetMeta,
  fetchBusiestContracts,
  fetchContractActivity,
  fetchContractCounts,
  fetchContractLife,
  fetchContractTransactions,
  fetchIndexStatus,
  fetchTransactionLedgers,
  indexerAvailable,
  INDEXER_PAGE,
  isFromStart,
  reaches,
} from "./client";
import { resetFailoverState } from "@/lib/failover";

const CONTRACT = "CDWMA5P5CYR7JNUGTQVETOCSJZWSGNLEILF7JMBF3QIV5BKKVGDKKI4G";

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubIndexer(status: number, body: object) {
  const fetchMock = vi.fn(async (_url: unknown) => {
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const WIRE_TRANSACTION = {
  tx_hash: "9e406310c1158642e61a77515d15315266962df785139d1842d16535668e6c0a",
  ledger: 62858188,
  closed_at: "2026-06-03T04:59:27Z",
  function: "cm_marked",
  args: ["GC6W52VIANBUNTGVW4AHRSIOZRUYBSHKVLSUJULMA6TUGU6TBMUOKICV", "1"],
  fee_charged: "5577830576",
};

test("indexes exist for mainnet only", () => {
  expect(indexerAvailable("mainnet")).toBe(true);
  expect(indexerAvailable("testnet")).toBe(false);
});

test("requests the first page and maps the wire shape", async () => {
  const fetchMock = stubIndexer(200, {
    transactions: [WIRE_TRANSACTION],
    next_cursor: "62858187-" + "0f".repeat(32),
  });

  const page = await fetchContractTransactions("mainnet", CONTRACT);

  const url = String(fetchMock.mock.calls[0][0]);
  expect(url).toContain(`/contracts/${CONTRACT}/transactions`);
  expect(url).toContain(`limit=${INDEXER_PAGE}`);
  expect(url).not.toContain("cursor");
  expect(page.transactions).toEqual([
    {
      txHash: WIRE_TRANSACTION.tx_hash,
      ledger: 62858188,
      closedAt: "2026-06-03T04:59:27Z",
      functionName: "cm_marked",
      args: WIRE_TRANSACTION.args,
      feeCharged: "5577830576",
    },
  ]);
  expect(page.nextCursor).toBe("62858187-" + "0f".repeat(32));
});

test("passes the cursor through and ends paging without one", async () => {
  const fetchMock = stubIndexer(200, { transactions: [] });

  const cursor = "62858187-" + "0f".repeat(32);
  const page = await fetchContractTransactions("mainnet", CONTRACT, { cursor });

  expect(String(fetchMock.mock.calls[0][0])).toContain("cursor=" + cursor);
  expect(page.transactions).toEqual([]);
  expect(page.nextCursor).toBeUndefined();
});

test("serializes the filters and leaves unset ones out", async () => {
  const fetchMock = stubIndexer(200, { transactions: [] });

  await fetchContractTransactions("mainnet", CONTRACT, {
    functionName: "work",
    from: "2026-01-01T00:00:00Z",
  });

  const url = String(fetchMock.mock.calls[0][0]);
  expect(url).toContain("function=work");
  expect(url).toContain("from=2026-01-01T00%3A00%3A00Z");
  expect(url).not.toContain("to=");
  expect(url).not.toContain("cursor");
});

test("surfaces the server's own error message", async () => {
  stubIndexer(400, { error: "invalid contract address" });

  await expect(
    fetchContractTransactions("mainnet", CONTRACT),
  ).rejects.toThrowError(/invalid contract address/);
});

test("rejects a malformed entry instead of rendering it", async () => {
  stubIndexer(200, {
    transactions: [{ ...WIRE_TRANSACTION, fee_charged: 5577830576 }],
  });

  await expect(
    fetchContractTransactions("mainnet", CONTRACT),
  ).rejects.toThrowError(/malformed entry/);
});

test("refuses to call a network with no indexer", async () => {
  await expect(
    fetchContractTransactions("testnet", CONTRACT),
  ).rejects.toThrowError(/no indexer/);
});

test("says in which ledgers a transaction can be", async () => {
  const hash = "ab".repeat(32);
  const fetchMock = stubIndexer(200, {
    ledgers: [12761110, 38918910],
    first_ledger: 3,
    last_ledger: 66200000,
  });

  await expect(fetchTransactionLedgers("mainnet", hash)).resolves.toEqual({
    ledgers: [12761110, 38918910],
    firstLedger: 3,
    lastLedger: 66200000,
  });
  expect(String(fetchMock.mock.calls[0][0])).toMatch(
    new RegExp(`/transactions/${hash}/ledgers$`),
  );
});

test.each([
  { ledgers: ["3"], first_ledger: 3, last_ledger: 9 },
  { ledgers: [-3], first_ledger: 3, last_ledger: 9 },
  { ledgers: null, first_ledger: 3, last_ledger: 9 },
  { ledgers: [], last_ledger: 9 },
])("does not guess where a transaction is from %j", async (body) => {
  stubIndexer(200, body);

  await expect(
    fetchTransactionLedgers("mainnet", "ab".repeat(32)),
  ).rejects.toThrow("malformed");
});

test("an index is whole from the first ledger that was used until another history begins", () => {
  const index = { firstLedger: 3, lastLedger: 100 };
  expect(isFromStart(index)).toBe(true);
  expect(isFromStart({ ...index, firstLedger: 4 })).toBe(false);
  expect(reaches(index, 100)).toBe(true);
  expect(reaches(index, 101)).toBe(true);
  expect(reaches(index, 102)).toBe(false);
});

const MAKER = "GC6W52VIANBUNTGVW4AHRSIOZRUYBSHKVLSUJULMA6TUGU6TBMUOKICV";

const WIRE_CREATED = {
  ledger: 61226332,
  place: 167,
  closed_at: "2026-02-14T08:12:34Z",
  hash: "16".repeat(32),
  what: "created",
  subject: CONTRACT,
  code: "92".repeat(32),
  until: 63299931,
  source: MAKER,
  deployer: MAKER,
};

const WIRE_CHANGED = {
  ledger: 65008090,
  place: 162,
  closed_at: "2026-10-18T12:23:52Z",
  hash: "b5".repeat(32),
  what: "changed",
  subject: CONTRACT,
  code: "be".repeat(32),
  before: "92".repeat(32),
  source: MAKER,
  called: CONTRACT,
  function: "upgrade",
};

const WIRE_LIFE = {
  first_ledger: 2,
  last_ledger: 66239999,
  last_closed_at: "2026-12-28T20:58:05Z",
  made: WIRE_CREATED,
  counts: { uploaded: 0, created: 1, changed: 21, restored: 2, extended: 40 },
  events: [WIRE_CHANGED],
  next: "65008090-162",
};

const CREATED = {
  what: "created",
  ledger: 61226332,
  closedAt: "2026-02-14T08:12:34Z",
  txHash: "16".repeat(32),
  source: MAKER,
  deployer: MAKER,
  code: "92".repeat(32),
  until: 63299931,
};

const CHANGED = {
  what: "changed",
  ledger: 65008090,
  closedAt: "2026-10-18T12:23:52Z",
  txHash: "b5".repeat(32),
  source: MAKER,
  called: CONTRACT,
  functionName: "upgrade",
  code: "be".repeat(32),
};

test("tells what happened to a contract", async () => {
  const fetchMock = stubIndexer(200, WIRE_LIFE);

  await expect(
    fetchContractLife("mainnet", CONTRACT, {
      what: "changed",
      cursor: "65398713-197",
    }),
  ).resolves.toEqual({
    events: [CHANGED],
    nextCursor: "65008090-162",
    made: CREATED,
    counts: { created: 1, changed: 21, restored: 2, extended: 40 },
    lastLedger: 66239999,
    lastClosedAt: "2026-12-28T20:58:05Z",
  });
  const { pathname, searchParams } = new URL(
    String(fetchMock.mock.calls[0][0]),
  );
  expect(pathname).toBe(`/contracts/${CONTRACT}/life`);
  expect(Object.fromEntries(searchParams)).toEqual({
    limit: String(INDEXER_PAGE),
    what: "changed",
    before: "65398713-197",
  });
});

test("asks for all of it when nobody says for what", async () => {
  const fetchMock = stubIndexer(200, WIRE_LIFE);
  await fetchContractLife("mainnet", CONTRACT);

  expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/life\?limit=20$/);
});

test.each([undefined, null])(
  "a contract can be younger than the index, which then says %s",
  async (none) => {
    stubIndexer(200, { ...WIRE_LIFE, made: none, next: none, events: [] });

    await expect(fetchContractLife("mainnet", CONTRACT)).resolves.toMatchObject(
      { events: [], made: undefined, nextCursor: undefined },
    );
  },
);

test.each([
  { events: null },
  { events: [{ ...WIRE_CHANGED, what: "renamed" }] },
  { events: [{ ...WIRE_CHANGED, ledger: "65008090" }] },
  { events: [{ ...WIRE_CHANGED, closed_at: "lately" }] },
  { events: [{ ...WIRE_CHANGED, source: undefined }] },
  { events: [{ ...WIRE_CHANGED, called: 7 }] },
  { events: [{ ...WIRE_CHANGED, until: -1 }] },
  { made: { ...WIRE_CREATED, hash: 16 } },
  { counts: null },
  { counts: { changed: 1 } },
  { last_ledger: "66239999" },
  { last_closed_at: "lately" },
])("does not guess what happened to a contract from %j", async (part) => {
  stubIndexer(200, { ...WIRE_LIFE, ...part });

  await expect(fetchContractLife("mainnet", CONTRACT)).rejects.toThrow(
    "malformed",
  );
});

test("says how far the index has read", async () => {
  const fetchMock = stubIndexer(200, {
    last_ledger: 66193855,
    last_closed_at: "2026-12-26T04:52:07Z",
    behind_seconds: 12,
  });

  expect(await fetchIndexStatus("mainnet")).toEqual({
    ledger: 66193855,
    closedAt: "2026-12-26T04:52:07Z",
    behindSeconds: 12,
  });
  expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/status$/);

  stubIndexer(200, { last_ledger: 66193855 });
  await expect(fetchIndexStatus("mainnet")).rejects.toThrowError(/malformed/);
});

const ISSUER = "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA";

test("names the contracts that were called the most", async () => {
  const fetchMock = stubIndexer(200, {
    from: "2026-12-25T13:00:00Z",
    to: "2026-12-26T13:00:00Z",
    calls: 1503360,
    contracts: [{ contract: CONTRACT, calls: 376764, function: "harvest" }],
  });

  expect(await fetchBusiestContracts("mainnet")).toEqual({
    until: "2026-12-26T13:00:00Z",
    contracts: [{ contract: CONTRACT, calls: 376764, functionName: "harvest" }],
  });
  expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/contracts\/busiest$/);

  stubIndexer(200, { to: "2026-12-26T13:00:00Z", contracts: [{ calls: 1 }] });
  await expect(fetchBusiestContracts("mainnet")).rejects.toThrow("malformed");
  await expect(fetchBusiestContracts("testnet")).rejects.toThrow("no indexer");
});

const OTHER = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const WIRE_ACTIVITY = {
  from: "2026-12-25T19:00:00Z",
  to: "2026-12-26T19:00:00Z",
  step_seconds: 43_200,
  calls: 1050,
  calls_before: 800,
  contracts: 9,
  new_contracts: 1,
  steps: [420, 630],
  busiest: [
    {
      contract: CONTRACT,
      function: "plant",
      calls: 1000,
      calls_before: 700,
      steps: [400, 600],
    },
  ],
  rising: [],
  new: [
    {
      contract: OTHER,
      function: "swap",
      calls: 5,
      calls_before: 0,
      first_called_at: "2026-12-26T09:14:08Z",
      steps: [0, 5],
    },
  ],
  falling: [
    {
      contract: OTHER,
      function: "burn",
      calls: 0,
      calls_before: 60,
      steps: [0, 0],
    },
  ],
};

test("reads how often contracts were called within a period", async () => {
  const fetchMock = stubIndexer(200, WIRE_ACTIVITY);

  expect(await fetchContractActivity("mainnet", "week")).toEqual({
    period: "week",
    from: "2026-12-25T19:00:00Z",
    to: "2026-12-26T19:00:00Z",
    stepSeconds: 43_200,
    calls: 1050,
    callsBefore: 800,
    contracts: 9,
    newContracts: 1,
    steps: [420, 630],
    busiest: [
      {
        contract: CONTRACT,
        functionName: "plant",
        calls: 1000,
        callsBefore: 700,
        firstCalledAt: undefined,
        steps: [400, 600],
      },
    ],
    rising: [],
    newcomers: [
      {
        contract: OTHER,
        functionName: "swap",
        calls: 5,
        callsBefore: 0,
        firstCalledAt: "2026-12-26T09:14:08Z",
        steps: [0, 5],
      },
    ],
    falling: [
      {
        contract: OTHER,
        functionName: "burn",
        calls: 0,
        callsBefore: 60,
        firstCalledAt: undefined,
        steps: [0, 0],
      },
    ],
  });
  expect(String(fetchMock.mock.calls[0][0])).toMatch(
    /\/contracts\/activity\?period=week$/,
  );
});

test("calls from before the index begins are unknown, not none", async () => {
  const [busiest] = WIRE_ACTIVITY.busiest;
  stubIndexer(200, {
    ...WIRE_ACTIVITY,
    calls_before: null,
    busiest: [{ ...busiest, calls_before: null }],
  });

  const activity = await fetchContractActivity("mainnet", "year");
  expect(activity.callsBefore).toBeUndefined();
  expect(activity.busiest[0].callsBefore).toBeUndefined();
});

const [WIRE_BUSIEST] = WIRE_ACTIVITY.busiest;
const [WIRE_NEW] = WIRE_ACTIVITY.new;

test.each([
  ["nothing", { ...WIRE_ACTIVITY, calls: undefined }],
  ["a count in words", { ...WIRE_ACTIVITY, contracts: "9" }],
  ["less than none", { ...WIRE_ACTIVITY, new_contracts: -1 }],
  ["no moment", { ...WIRE_ACTIVITY, to: "soon" }],
  ["no step", { ...WIRE_ACTIVITY, steps: [], from: WIRE_ACTIVITY.to }],
  ["a step too few", { ...WIRE_ACTIVITY, steps: [1050] }],
  ["steps of another length", { ...WIRE_ACTIVITY, step_seconds: 3600 }],
  ["half a call", { ...WIRE_ACTIVITY, steps: [420.5, 629.5] }],
  ["no list", { ...WIRE_ACTIVITY, rising: undefined }],
  ["no list of what fell", { ...WIRE_ACTIVITY, falling: undefined }],
  ["a list of nothing", { ...WIRE_ACTIVITY, busiest: [{}] }],
  [
    "a contract with a step too few",
    { ...WIRE_ACTIVITY, busiest: [{ ...WIRE_BUSIEST, steps: [1000] }] },
  ],
  [
    "less than no calls before",
    {
      ...WIRE_ACTIVITY,
      falling: [{ ...WIRE_ACTIVITY.falling[0], calls_before: -1 }],
    },
  ],
  [
    "a new contract without its first call",
    { ...WIRE_ACTIVITY, new: [{ ...WIRE_NEW, first_called_at: null }] },
  ],
])("an answer with %s is no answer", async (_, body) => {
  stubIndexer(200, body);

  await expect(fetchContractActivity("mainnet", "day")).rejects.toThrowError(
    /malformed/,
  );
});

const WEEK = {
  from: "2026-12-20T00:00:00Z",
  to: "2026-12-27T00:00:00Z",
  step_seconds: 86_400,
};
const WIRE_SWAPPED = {
  contract: CONTRACT,
  function: "swap_chained",
  calls: 1117,
  calls_before: 1925,
  first_hour: "2024-07-01T12:00:00Z",
  steps: [160, 159, 158, 160, 160, 160, 160],
};
const WIRE_UNCALLED = {
  contract: OTHER,
  calls: 0,
  calls_before: 0,
  steps: [0, 0, 0, 0, 0, 0, 0],
};

test("reads how often certain contracts were called, also if never", async () => {
  const fetchMock = stubIndexer(200, {
    ...WEEK,
    contracts: [WIRE_SWAPPED, WIRE_UNCALLED],
  });

  const counts = await fetchContractCounts(
    "mainnet",
    [CONTRACT, OTHER],
    "week",
  );
  expect(counts).toMatchObject({
    period: "week",
    from: WEEK.from,
    to: WEEK.to,
    stepSeconds: 86_400,
  });
  expect([...counts.contracts]).toEqual([
    [
      CONTRACT,
      {
        contract: CONTRACT,
        functionName: "swap_chained",
        calls: 1117,
        callsBefore: 1925,
        firstCalledAt: undefined,
        inUseSince: "2024-07-01T12:00:00Z",
        steps: WIRE_SWAPPED.steps,
      },
    ],
    [
      OTHER,
      {
        contract: OTHER,
        functionName: undefined,
        calls: 0,
        callsBefore: 0,
        firstCalledAt: undefined,
        inUseSince: undefined,
        steps: WIRE_UNCALLED.steps,
      },
    ],
  ]);
  expect(String(fetchMock.mock.calls[0][0])).toMatch(
    new RegExp(
      `/contracts/counts\\?period=week&contracts=${CONTRACT},${OTHER}$`,
    ),
  );
});

test("a contract is new when its first call ever was within the week", async () => {
  stubIndexer(200, {
    ...WEEK,
    contracts: [
      { ...WIRE_SWAPPED, first_hour: "2026-12-20T00:00:00Z" },
      { ...WIRE_UNCALLED, first_hour: "2026-12-19T23:00:00Z" },
    ],
  });

  const { contracts } = await fetchContractCounts(
    "mainnet",
    [CONTRACT, OTHER],
    "week",
  );
  expect(contracts.get(CONTRACT)!.firstCalledAt).toBe("2026-12-20T00:00:00Z");
  expect(contracts.get(OTHER)!.firstCalledAt).toBeUndefined();
});

test("what a contract was called for before the week says nothing about it", async () => {
  stubIndexer(200, {
    ...WEEK,
    contracts: [
      { ...WIRE_UNCALLED, calls_before: 3, function: "burn" },
      { ...WIRE_SWAPPED, contract: CONTRACT, calls_before: null },
    ],
  });

  const { contracts } = await fetchContractCounts(
    "mainnet",
    [OTHER, CONTRACT],
    "week",
  );
  expect(contracts.get(OTHER)).toMatchObject({ calls: 0, callsBefore: 3 });
  expect(contracts.get(OTHER)!.functionName).toBeUndefined();
  expect(contracts.get(CONTRACT)!.callsBefore).toBeUndefined();
});

test("asks for at most 100 contracts at once", async () => {
  const asked: string[][] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const contracts = url.split("contracts=")[1].split(",");
    asked.push(contracts);
    const entries = contracts.map((contract) => ({
      ...WIRE_UNCALLED,
      contract,
    }));
    return Response.json({ ...WEEK, contracts: entries });
  });
  const many = Array.from({ length: 201 }, (_, index) => `C${index}`);

  const { contracts } = await fetchContractCounts("mainnet", many, "week");
  expect(asked.map(({ length }) => length)).toEqual([100, 100, 1]);
  expect(asked.flat()).toEqual(many);
  expect([...contracts.keys()]).toEqual(many);
});

test("counts that end at different moments are not put together", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const contracts = url.split("contracts=")[1].split(",");
    // midnight comes between the two requests
    const days =
      contracts.length === 100
        ? WEEK
        : {
            ...WEEK,
            from: "2026-12-21T00:00:00Z",
            to: "2026-12-28T00:00:00Z",
          };
    return Response.json({
      ...days,
      contracts: contracts.map((contract) => ({ ...WIRE_UNCALLED, contract })),
    });
  });
  const many = Array.from({ length: 101 }, (_, index) => `C${index}`);

  await expect(
    fetchContractCounts("mainnet", many, "week"),
  ).rejects.toThrowError(/different times/);
});

test("counts each hour of a day, and what is new within it", async () => {
  const fetchMock = stubIndexer(200, {
    from: "2026-12-26T19:00:00Z",
    to: "2026-12-27T19:00:00Z",
    step_seconds: 3600,
    contracts: [
      {
        ...WIRE_SWAPPED,
        first_hour: "2026-12-26T18:00:00Z",
        steps: Array.from({ length: 24 }, (_, hour) => hour),
      },
    ],
  });

  const day = await fetchContractCounts("mainnet", [CONTRACT], "day");
  expect(String(fetchMock.mock.calls[0][0])).toContain("?period=day&");
  expect(day).toMatchObject({ period: "day", stepSeconds: 3600 });
  expect(day.contracts.get(CONTRACT)!.steps).toHaveLength(24);
  expect(day.contracts.get(CONTRACT)!.firstCalledAt).toBeUndefined();
});

test("counts are all there or not at all", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const contracts = url.split("contracts=")[1].split(",");
    return contracts.length < 100
      ? Response.json({ error: "too slow" }, { status: 500 })
      : Response.json({
          ...WEEK,
          contracts: contracts.map((contract) => ({
            ...WIRE_UNCALLED,
            contract,
          })),
        });
  });
  const many = Array.from({ length: 101 }, (_, index) => `C${index}`);

  await expect(fetchContractCounts("mainnet", many, "week")).rejects.toThrow();
});

test.each([
  ["no list", { ...WEEK }],
  ["no moment", { ...WEEK, from: "last week", contracts: [WIRE_SWAPPED] }],
  ["no time", { ...WEEK, from: WEEK.to, contracts: [WIRE_SWAPPED] }],
  [
    "steps of no length",
    { ...WEEK, step_seconds: 0, contracts: [WIRE_SWAPPED] },
  ],
  ["a contract too few", { ...WEEK, contracts: [] }],
  [
    "a contract too many",
    { ...WEEK, contracts: [WIRE_SWAPPED, WIRE_UNCALLED] },
  ],
  ["another contract", { ...WEEK, contracts: [WIRE_UNCALLED] }],
  [
    "a step too few",
    { ...WEEK, contracts: [{ ...WIRE_SWAPPED, steps: [1117] }] },
  ],
  [
    "calls in words",
    { ...WEEK, contracts: [{ ...WIRE_SWAPPED, calls: "1117" }] },
  ],
  [
    "a first call at no moment",
    { ...WEEK, contracts: [{ ...WIRE_SWAPPED, first_hour: "long ago" }] },
  ],
  [
    "a function without a name",
    { ...WEEK, contracts: [{ ...WIRE_SWAPPED, function: 7 }] },
  ],
])("counts with %s are no counts", async (_, body) => {
  stubIndexer(200, body);

  await expect(
    fetchContractCounts("mainnet", [CONTRACT], "week"),
  ).rejects.toThrowError(/malformed/);
});

test("maps asset meta and treats a 404 as a plain no", async () => {
  const fetchMock = stubIndexer(200, {
    name: "Aquarius",
    description: "the aqua token",
    domain: "aqua.network",
    icon: true,
  });

  const meta = await fetchAssetMeta("mainnet", "AQUA", ISSUER);

  expect(String(fetchMock.mock.calls[0][0])).toContain(
    `/assets/AQUA/${ISSUER}/meta`,
  );
  expect(meta).toEqual({
    name: "Aquarius",
    description: "the aqua token",
    domain: "aqua.network",
    icon: true,
  });

  stubIndexer(404, { error: "no meta for this asset" });
  expect(await fetchAssetMeta("mainnet", "AQUA", ISSUER)).toBeNull();
});

test("asset meta without a domain is malformed, not partial", async () => {
  stubIndexer(200, { name: "Aquarius" });

  await expect(fetchAssetMeta("mainnet", "AQUA", ISSUER)).rejects.toThrowError(
    /malformed/,
  );
});

test("asset meta is a quiet null on a network with no indexer", async () => {
  expect(await fetchAssetMeta("testnet", "AQUA", ISSUER)).toBeNull();
});

const ACCOUNT = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

const WIRE_PAST = {
  ledger: 38115806,
  place: 122,
  closed_at: "2021-11-04T09:12:41Z",
  succeeded: true,
  kind: "path_payment",
  operations: 100,
  source: ACCOUNT,
  other: ISSUER,
  sent: { token: "XLM", amount: "9223372036854775807" },
  received: { token: `AQUA-${ISSUER}`, amount: "1" },
};

const WIRE_PAGE = {
  transactions: [WIRE_PAST],
  next: "38115806-122",
  left_out: 2279,
  first_ledger: 2,
  last_ledger: 66239999,
};

test("asks for the newest transactions of an account and maps the wire shape", async () => {
  const fetchMock = stubIndexer(200, WIRE_PAGE);

  const page = await fetchAccountTransactions("mainnet", ACCOUNT);

  const url = new URL(String(fetchMock.mock.calls[0][0]));
  expect(url.pathname).toBe(`/accounts/${ACCOUNT}/transactions`);
  expect([...url.searchParams]).toEqual([["limit", String(INDEXER_PAGE)]]);
  expect(page).toEqual({
    transactions: [
      {
        ledger: 38115806,
        place: 122,
        closedAt: "2021-11-04T09:12:41Z",
        succeeded: true,
        kind: "path_payment",
        operations: 100,
        source: ACCOUNT,
        other: ISSUER,
        // more than a number can hold
        sent: { token: "XLM", amount: "9223372036854775807" },
        received: { token: `AQUA-${ISSUER}`, amount: "1" },
        functionName: undefined,
      },
    ],
    next: "38115806-122",
    leftOut: 2279,
    firstLedger: 2,
    lastLedger: 66239999,
    lastClosedAt: undefined,
    first: undefined,
  });
});

test("goes on below a place, or begins at a time", async () => {
  const fetchMock = stubIndexer(200, { ...WIRE_PAGE, transactions: [] });

  await fetchAccountTransactions("mainnet", ACCOUNT, { before: "38115806-0" });
  await fetchAccountTransactions("mainnet", ACCOUNT, {
    to: "2019-12-31T23:59:59Z",
  });

  const asked = fetchMock.mock.calls.map(([url]) => {
    const { searchParams } = new URL(String(url));
    return [searchParams.get("before"), searchParams.get("to")];
  });
  expect(asked).toEqual([
    ["38115806-0", null],
    [null, "2019-12-31T23:59:59Z"],
  ]);
});

test("takes what a newer index says besides", async () => {
  const first = { ...WIRE_PAST, ledger: 3, place: 0, kind: "create_account" };
  stubIndexer(200, {
    ...WIRE_PAGE,
    next: null,
    last_closed_at: "2026-12-28T20:58:05Z",
    first,
  });

  const page = await fetchAccountTransactions("mainnet", ACCOUNT);

  expect(page.next).toBeUndefined();
  expect(page.lastClosedAt).toBe("2026-12-28T20:58:05Z");
  expect(page.first).toMatchObject({ ledger: 3, place: 0 });
});

test("an index that does not know the time it was asked for has no answer", async () => {
  stubIndexer(200, WIRE_PAGE);

  await expect(
    fetchAccountTransactions("mainnet", ACCOUNT, {
      to: "2019-12-31T23:59:59Z",
    }),
  ).rejects.toThrowError(/no answer for this time/);
});

test("a failed one can leave open how much it was about", async () => {
  stubIndexer(200, {
    ...WIRE_PAGE,
    transactions: [
      { ...WIRE_PAST, succeeded: false, sent: { token: "XLM" }, other: null },
    ],
  });

  const { transactions } = await fetchAccountTransactions("mainnet", ACCOUNT);

  expect(transactions[0].sent).toEqual({ token: "XLM", amount: undefined });
  expect(transactions[0].other).toBeUndefined();
});

test.each([
  ["no list", { transactions: undefined }],
  ["no first ledger", { first_ledger: undefined }],
  ["a next page that is no place", { next: "17" }],
  ["a time that is none", { last_closed_at: "yesterday" }],
  ["an entry without a place", { transactions: [{ ...WIRE_PAST, place: -1 }] }],
  ["a ledger in quotes", { transactions: [{ ...WIRE_PAST, ledger: "3" }] }],
  [
    "an amount that is a number",
    {
      transactions: [{ ...WIRE_PAST, sent: { token: "XLM", amount: 5 } }],
    },
  ],
  [
    "an amount that is not whole",
    {
      transactions: [{ ...WIRE_PAST, sent: { token: "XLM", amount: "0.5" } }],
    },
  ],
  ["a first one that is none", { first: {} }],
])("rejects an account history with %s", async (_, damage) => {
  stubIndexer(200, { ...WIRE_PAGE, ...damage });

  await expect(
    fetchAccountTransactions("mainnet", ACCOUNT),
  ).rejects.toThrowError(/malformed/);
});
