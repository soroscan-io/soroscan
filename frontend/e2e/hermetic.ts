import { expect, type Page } from "@playwright/test";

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

// names of well-known accounts, read by the money flow
export const DIRECTORY = "https://api.stellar.expert/**";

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
    DIRECTORY,
  ]) {
    await page.route(pattern, (route) => route.abort());
  }
}

/** Opens a path and proves that no request carried `value` off the site. */
export async function expectNoLookup(page: Page, path: string, value: string) {
  const lookups: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const sent = url.pathname + url.search + (request.postData() ?? "");
    if (url.hostname !== "localhost" && sent.includes(value)) {
      lookups.push(request.url());
    }
  });
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  expect(lookups).toEqual([]);
}
