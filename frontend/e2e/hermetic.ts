import { expect, type Page, type Route } from "@playwright/test";
import { StrKey } from "@stellar/stellar-sdk/base";
import cases from "../src/lib/archive/ledgers.cases.json" with { type: "json" };
import { batch } from "../src/lib/archive/ledgers.fixture";
import { answerFrom } from "../src/lib/ledger-entry.fixture";

export const RPC_PROVIDERS = [
  "https://mainnet.sorobanrpc.com/**",
  "https://rpc.ankr.com/**",
  "https://soroban-rpc.mainnet.stellar.gateway.fm/**",
  "https://stellar.api.onfinality.io/**",
];

// the public ledger archive, the only source of diagnostic events for a
// transaction older than RPC retention
export const LEDGER_ARCHIVE =
  "https://aws-public-blockchain.s3.amazonaws.com/**";

// soroscan's own contract-invocations index
export const INDEXER = "https://api.soroscan.io/**";
export const COUNTS = "https://api.soroscan.io/contracts/counts?*";
export const ACTIVITY = "https://api.soroscan.io/contracts/activity?*";
export const POST_QUANTUM = "https://api.soroscan.io/post-quantum";

// soroscan's own list of known names, projects and what was reported
export const LABELS = "https://soroscan-io.github.io/**";

// knows which code it built from which source
export const GITHUB = "https://api.github.com/**";

export const HORIZON_PROVIDERS = [
  "https://horizon.stellar.org/**",
  "https://horizon.stellar.lobstr.co/**",
];

// the bare https catch-all has been observed leaking real requests, so
// every live host the app knows also gets an explicit abort; specs
// register their own fulfilling routes afterwards, which take precedence
export async function blockLiveHosts(page: Page) {
  await page.route("https://**", (route) => route.abort());
  for (const pattern of [
    ...HORIZON_PROVIDERS,
    ...RPC_PROVIDERS,
    LEDGER_ARCHIVE,
    INDEXER,
    LABELS,
    GITHUB,
  ]) {
    await page.route(pattern, (route) => route.abort());
  }
}

/** A well-formed address for each number. */
export const contractOf = (seed: number) =>
  StrKey.encodeContract(new Uint8Array(32).fill(seed));
export const accountOf = (seed: number) =>
  StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(seed));

/** Lets the ledger hold these entries and nothing else. */
export async function keepInLedger(
  page: Page,
  entries: string[],
  {
    providers = RPC_PROVIDERS,
    ...life
  }: {
    providers?: string[];
    latestLedger?: number;
    liveUntilLedgerSeq?: number;
    lastModifiedLedgerSeq?: number;
  } = {},
) {
  const answerTo = answerFrom(entries, life);
  for (const pattern of providers) {
    await page.route(pattern, (route) => {
      const { id, method, params } = route.request().postDataJSON();
      return method === "getLedgerEntries"
        ? route.fulfill({
            json: { jsonrpc: "2.0", id, result: answerTo(params.keys) },
          })
        : route.fallback();
    });
  }
}

/** The archive with the ledgers of the fixture. Tells which were read. */
export async function openArchive(page: Page): Promise<number[]> {
  const read: number[] = [];
  const held = new Set(cases.map(({ ledger }) => ledger.sequence));
  await page.route(LEDGER_ARCHIVE, (route) => {
    const sequence = Number(/--(\d+)\.xdr/.exec(route.request().url())?.[1]);
    if (!held.has(sequence)) {
      return route.fulfill({ status: 404 });
    }
    read.push(sequence);
    return route.fulfill({
      body: Buffer.from(batch),
      contentType: "application/octet-stream",
    });
  });
  return read;
}

/** Numbers operations as Horizon does, with a ledger for each transaction. */
export function numbered<T extends { transaction_hash: string }>(
  operations: T[],
  newest: number,
) {
  const hashes = operations.map(({ transaction_hash: hash }) => hash);
  return operations.map((operation, index) => {
    const start = hashes.indexOf(operation.transaction_hash);
    const step = BigInt(4096 + index - start + 1);
    const id = String((BigInt(newest - start) << 32n) + step);
    return { ...operation, id, paging_token: id };
  });
}

export interface ListedOperation {
  id: string;
  transaction_hash: string;
  source_account: string;
  created_at: string;
  transaction: object;
}

/** The transactions of these operations, the way Horizon lists them. */
export function transactionsOf(operations: ListedOperation[]) {
  const hashes = operations.map(({ transaction_hash: hash }) => hash);
  return operations
    .filter((_, index) => hashes.indexOf(hashes[index]) === index)
    .map(({ id, transaction_hash: hash, transaction, ...operation }) => ({
      hash,
      paging_token: String((BigInt(id) >> 12n) << 12n),
      source_account: operation.source_account,
      created_at: operation.created_at,
      operation_count: hashes.filter((other) => other === hash).length,
      ...transaction,
    }));
}

/** Something to wait for, and what ends the wait. */
export function wait(): [Promise<void>, () => void] {
  let end = () => {};
  const isOver = new Promise<void>((resolve) => {
    end = resolve;
  });
  return [isOver, () => end()];
}

/** Hides the tab, and comes back to it after a while on its installed clock. */
export async function comeBackAfter(page: Page, time: string) {
  const turn = (state: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value,
      });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    }, state);
  await turn("hidden");
  await page.clock.fastForward(time);
  await turn("visible");
}

/** What one unit cost in each of the last hours, oldest first, by market. */
export type Markets = Record<string, number[]>;

const HOUR = 3_600_000;

/**
 * Answers a question about prices the way Horizon does: it refuses a time
 * that is no whole number of milliseconds, and its clock runs `aheadMs` off
 * the one of the browser. In each hour 1,000 of the base asset are traded.
 */
export function fulfillPrices(route: Route, markets: Markets, aheadMs = 0) {
  const { searchParams } = new URL(route.request().url());
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-expose-headers": "date",
    date: new Date(Date.now() + aheadMs).toUTCString(),
  };
  const end = searchParams.get("end_time") ?? "";
  if (!/^\d+$/.test(end)) {
    return route.fulfill({ status: 400, headers, json: {} });
  }
  const market = ["base", "counter"]
    .map((side) => searchParams.get(`${side}_asset_code`) ?? "XLM")
    .join("/");
  const prices = markets[market] ?? [];
  // like Horizon, which leaves out what begins at the end or runs beyond it
  const latest = Math.floor(Number(end) / HOUR) - 1;
  const records = prices.map((price, index) => ({
    timestamp: String((latest - (prices.length - 1 - index)) * HOUR),
    trade_count: "10",
    base_volume: "1000.0000000",
    counter_volume: (1000 * price).toFixed(7),
    close_r: { n: String(Math.round(price * 1e7)), d: "10000000" },
  }));
  return route.fulfill({ headers, json: { _embedded: { records } } });
}

/** A contract that is called, with its calls on an ordinary day. */
export interface CalledContract {
  contract: string;
  name: string;
  calls: number;
  /** on a day of the period before */
  before: number;
  firstCalledAt?: string;
}

const PERIODS = {
  day: { days: 1, steps: 24, to: "2026-12-26T19:00:00Z" },
  week: { days: 7, steps: 7, to: "2026-12-26T00:00:00Z" },
  month: { days: 30, steps: 30, to: "2026-12-26T00:00:00Z" },
  year: { days: 364, steps: 52, to: "2026-12-26T00:00:00Z" },
};
export type Period = keyof typeof PERIODS;

const sum = (amounts: number[]) =>
  amounts.reduce((total, amount) => total + amount, 0);

/** Spreads calls over a period, each of its steps with more than the last. */
function spread(calls: number, steps: number): number[] {
  const share = calls / ((steps * (steps + 1)) / 2);
  const amounts = Array.from({ length: steps }, (_, index) =>
    Math.floor(share * (index + 1)),
  );
  amounts[steps - 1] += calls - sum(amounts);
  return amounts;
}

/** What the index says about a period when only these were ever called. */
export function activityOf(period: Period, known: CalledContract[]) {
  const { days, steps, to } = PERIODS[period];
  const length = days * 24 * HOUR;
  const contracts = known.map((entry) => ({
    contract: entry.contract,
    function: entry.name,
    calls: entry.calls * days,
    calls_before: entry.before * days,
    first_called_at: entry.firstCalledAt,
    steps: spread(entry.calls * days, steps),
  }));
  const called = contracts.filter(({ calls }) => calls > 0);
  const newcomers = called.filter((entry) => entry.first_called_at);
  return {
    from: new Date(Date.parse(to) - length).toISOString(),
    to,
    step_seconds: length / steps / 1000,
    calls: sum(contracts.map(({ calls }) => calls)),
    calls_before: sum(contracts.map((entry) => entry.calls_before)),
    contracts: called.length,
    new_contracts: newcomers.length,
    steps: Array.from({ length: steps }, (_, index) =>
      sum(contracts.map((entry) => entry.steps[index])),
    ),
    busiest: called,
    rising: called.filter(
      (entry) => !entry.first_called_at && entry.calls > entry.calls_before,
    ),
    new: newcomers,
    falling: contracts.filter((entry) => entry.calls < entry.calls_before),
  };
}

interface Signed {
  /** seeds of the account and of the contract that it called */
  by: number;
  contract?: number;
  hash: string;
  name?: string;
  type: string;
  at: string;
}

/** What the index knows of post-quantum signatures, the newest of which is first. */
export function postQuantumOf(signed: Signed[], checkers: number[] = []) {
  const accounts = [...new Set(signed.map(({ by }) => by))].map((by) => {
    const own = signed.filter((one) => one.by === by);
    return {
      account: contractOf(by),
      types: [...new Set(own.map(({ type }) => type))].sort(),
      signatures: own.length,
      last_signed_at: own[0].at,
    };
  });
  return {
    last_ledger: 66_221_000,
    totals: {
      accounts: accounts.length,
      signatures: signed.length,
      contracts: checkers.length,
      programs: Math.min(checkers.length, 1),
    },
    accounts,
    signatures: signed.map(({ by, contract, hash, name, type, at }) => ({
      transaction_hash: hash,
      closed_at: at,
      account: contractOf(by),
      contract: contract === undefined ? null : contractOf(contract),
      function: name ?? null,
      type,
    })),
    contracts: checkers.map((seed) => ({
      contract: contractOf(seed),
      program: "ab".repeat(32),
      types: ["ml_dsa_65", "ml_dsa_87"],
      since: "2026-12-01T00:00:00Z",
    })),
  };
}

/** What the index says about these contracts, which nobody has to have called. */
export function countsOf(
  contracts: string[],
  known: CalledContract[],
  period: Period = "week",
) {
  const { from, to, step_seconds } = activityOf(period, []);
  const { days, steps } = PERIODS[period];
  return {
    from,
    to,
    step_seconds,
    contracts: contracts.map((contract) => {
      const entry = known.find((called) => called.contract === contract);
      const calls = (entry?.calls ?? 0) * days;
      return {
        contract,
        function: entry?.name,
        calls,
        calls_before: (entry?.before ?? 0) * days,
        first_hour: entry?.firstCalledAt,
        steps: spread(calls, steps),
      };
    }),
  };
}

/** Lets the index count contracts, and keeps what it was asked for. */
export async function countCalls(
  page: Page,
  answerTo: (contracts: string[], period: Period) => object | Promise<object>,
): Promise<[Period, string[]][]> {
  const asked: [Period, string[]][] = [];
  await page.route(COUNTS, async (route) => {
    const { searchParams } = new URL(route.request().url());
    const period = searchParams.get("period") as Period;
    const contracts = searchParams.get("contracts")!.split(",");
    asked.push([period, contracts]);
    await route.fulfill({ json: await answerTo(contracts, period) });
  });
  return asked;
}

/** Something that happened to a contract itself, as the index tells it. */
export interface PastEvent {
  what: "created" | "changed" | "restored" | "extended";
  ledger: number;
  closed_at: string;
  source: string;
  called?: string;
  function?: string;
  deployer?: string;
  code?: string;
  until?: number;
}

/** The hash of the transaction that did something in this ledger. */
export const hashIn = (ledger: number) => String(ledger).padStart(64, "0");

export const LIFE_PAGE = 20;

/**
 * Lets the index know what happened to a contract, newest first, and keeps
 * what it was asked for.
 */
export async function tellLife(
  page: Page,
  contract: string,
  events: PastEvent[],
  { lastLedger = 990 } = {},
): Promise<string[]> {
  const asked: string[] = [];
  const countOf = (what: string) =>
    events.filter((event) => event.what === what).length;
  await page.route(
    `https://api.soroscan.io/contracts/${contract}/life?*`,
    (route) => {
      const { search, searchParams } = new URL(route.request().url());
      asked.push(search);
      const what = searchParams.get("what");
      const before = Number(searchParams.get("before") ?? Infinity);
      const rows = events
        .filter((event) => what === null || event.what === what)
        .filter(({ ledger }) => ledger < before);
      const isMore = rows.length > LIFE_PAGE;
      return route.fulfill({
        json: {
          first_ledger: 2,
          last_ledger: lastLedger,
          events: rows
            .slice(0, LIFE_PAGE)
            .map((event) => ({ ...event, hash: hashIn(event.ledger) })),
          made: events
            .filter((event) => event.what === "created")
            .map((event) => ({ ...event, hash: hashIn(event.ledger) }))[0],
          next: isMore ? String(rows[LIFE_PAGE - 1].ledger) : undefined,
          last_closed_at: "2026-12-26T12:00:00Z",
          counts: {
            uploaded: 0,
            created: countOf("created"),
            changed: countOf("changed"),
            restored: countOf("restored"),
            extended: countOf("extended"),
          },
        },
      });
    },
  );
  return asked;
}

export const LOGO = "https://soroscan-io.github.io/directory/logos/logo.png";
const DOT = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** Serves a list with these entries in place of the public one, and any logo. */
export async function labelWith(
  page: Page,
  list: {
    names?: object[];
    reports?: object[];
    domains?: object[];
    projects?: object[];
  },
) {
  await page.route(LABELS, (route) =>
    route.request().url().endsWith(".png")
      ? route.fulfill({ contentType: "image/png", body: DOT })
      : route.fulfill({ json: { names: [], reports: [], ...list } }),
  );
}

/** Opens a path and proves that no request carried `value` off the site. */
export async function expectNoLookup(page: Page, path: string, value: string) {
  const lookups: string[] = [];
  const forms = [value, encodeURIComponent(value)];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const sent = url.pathname + url.search + (request.postData() ?? "");
    if (
      url.hostname !== "localhost" &&
      forms.some((form) => sent.includes(form))
    ) {
      lookups.push(request.url());
    }
  });
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  expect(lookups).toEqual([]);
}

/**
 * Where the text of each of these begins. All are measured in one go, because
 * the page can put something else in their place at any moment.
 */
export function places(page: Page, elements: string): Promise<number[][]> {
  return page.evaluate(
    (wanted) =>
      [...document.querySelectorAll(wanted)].map((element) => {
        const content = document.createRange();
        content.selectNodeContents(element);
        const { left, top } = content.getBoundingClientRect();
        return [Math.round(left), Math.round(top)];
      }),
    `main :is(${elements})`,
  );
}

/** What has to be moved sideways to be read, the page itself included. */
export function sideways(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("html, main *")]
      .filter((element) => {
        const { overflowX } = getComputedStyle(element);
        const moves = overflowX === "auto" || overflowX === "scroll";
        return (
          (moves || element === document.documentElement) &&
          element.scrollWidth > element.clientWidth + 1
        );
      })
      .map(
        (element) =>
          `<${element.localName}> by ${element.scrollWidth - element.clientWidth}px`,
      ),
  );
}
