import { expect, type Page, type Route } from "@playwright/test";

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

// soroscan's own list of known names and reported addresses
export const LABELS = "https://soroscan-io.github.io/**";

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
  ]) {
    await page.route(pattern, (route) => route.abort());
  }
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

/** Serves a list with these names and reports in place of the public one. */
export async function labelWith(
  page: Page,
  list: { names?: object[]; reports?: object[] },
) {
  await page.route(LABELS, (route) =>
    route.fulfill({ json: { names: [], reports: [], ...list } }),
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
