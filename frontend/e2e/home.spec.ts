import { expect, test, type Page, type Route } from "@playwright/test";
import {
  blockLiveHosts,
  comeBackAfter,
  fulfillPrices,
  HORIZON_PROVIDERS,
  INDEXER,
  labelWith,
  RPC_PROVIDERS,
  sideways,
  wait,
  type Markets,
} from "./hermetic";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const G2 = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
const C1 = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const C2 = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const KRAKEN = "GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM";
const SOURCE = "https://github.com/soroscan-io/directory";

function ledger(sequence: number, closedAt: string) {
  return {
    sequence,
    hash: "b1c2d3e4f5b1c2d3e4f5b1c2d3e4f5b1c2d3e4f5b1c2d3e4f5b1c2d3e4f5b1c2",
    closed_at: closedAt,
    successful_transaction_count: 180,
    failed_transaction_count: 20,
    operation_count: 400,
    tx_set_operation_count: 540,
    max_tx_set_size: 1000,
    total_coins: "105443902087.3472865",
    protocol_version: 27,
    paging_token: String(sequence) + "000000000",
  };
}

function sse(events: Array<{ id: string; data: object }>) {
  const frames = events
    .map((event) => `id: ${event.id}\ndata: ${JSON.stringify(event.data)}\n\n`)
    .join("");
  return {
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: `retry: 300000\n\n${frames}`,
  };
}

const AAAA = "aaaa".repeat(16);
const DDDD = "dddd".repeat(16);
const BEEF = "beef".repeat(16);

const OPERATIONS = [
  {
    id: "4",
    paging_token: "4",
    transaction_hash: "gggg".repeat(16),
    type: "payment",
    source_account: G1,
  },
  {
    id: "3",
    paging_token: "3",
    transaction_hash: BEEF,
    transaction_successful: false,
    type: "manage_sell_offer",
    source_account: G1,
    amount: "5.0000000",
    selling_asset_type: "credit_alphanum4",
    selling_asset_code: "US\u202EDC",
    buying_asset_type: "native",
  },
  {
    id: "2",
    paging_token: "2",
    transaction_hash: AAAA,
    type: "payment",
    source_account: G1,
    from: G1,
    to: G2,
    amount: "12.5000000",
    asset_type: "native",
    created_at: "2026-08-23T19:30:05Z",
  },
  {
    id: "1",
    paging_token: "1",
    transaction_hash: DDDD,
    type: "invoke_host_function",
    source_account: G1,
    address: "",
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      {
        type: "Address",
        value: "AAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQ==",
      },
      { type: "Sym", value: "AAAADwAAAAh0cmFuc2Zlcg==" },
    ],
    created_at: "2026-08-23T19:30:05Z",
  },
];

const recordsOf = (records: object[]) => ({
  json: { _embedded: { records } },
});

/** The newest ledger of the page the network answers with. */
let newest = 64000001;

const flat = (price: number, last: number) => [...Array(40).fill(price), last];

const MARKETS: Markets = {
  "XLM/USDC": flat(0.1, 0.11),
  "EURC/USDC": flat(1.25, 1.2),
  "AQUA/XLM": flat(0.002, 0.002),
};

/** The most called contracts, counted up to a while ago. */
function busiest(minutesAgo: number, contracts: object[]) {
  const to = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  return { from: to, to, calls: 100, contracts };
}

function horizonHandler(route: Route) {
  const { pathname, searchParams } = new URL(route.request().url());
  if (pathname === "/trade_aggregations") {
    return fulfillPrices(route, MARKETS);
  }
  // the account whose coins nobody can move anymore
  if (pathname.startsWith("/accounts/GALAXYVOID")) {
    return route.fulfill({
      json: {
        account_id: pathname.split("/")[2],
        sequence: "1",
        subentry_count: 0,
        signers: [],
        thresholds: {},
        balances: [{ asset_type: "native", balance: "55443902087.3472865" }],
      },
    });
  }
  if (pathname === "/ledgers" && searchParams.get("cursor") === "now") {
    return route.fulfill(
      sse([
        {
          id: "64000002000000000",
          data: ledger(64000002, "2026-08-23T19:30:11Z"),
        },
      ]),
    );
  }
  if (pathname === "/ledgers") {
    return route.fulfill(
      recordsOf([
        ledger(newest, "2026-08-23T19:30:05Z"),
        ledger(newest - 1, "2026-08-23T19:30:00Z"),
      ]),
    );
  }
  if (/^\/ledgers\/\d+\/operations$/.test(pathname)) {
    return route.fulfill(recordsOf(OPERATIONS));
  }
  return route.abort();
}

function lowHealthRoute(route: Route) {
  const request = route.request().postDataJSON() as {
    id: number;
    method: string;
  };
  if (request.method === "getFeeStats") {
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: request.id,
        result: {
          inclusionFee: { p50: "250" },
          // forty contract calls in each ledger
          sorobanInclusionFee: { transactionCount: "2000", ledgerCount: 50 },
        },
      },
    });
  }
  return route.fulfill({
    json: {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        status: "healthy",
        latestLedger: 63999000,
        latestLedgerCloseTime: 1756000000,
        oldestLedger: 63878040,
        oldestLedgerCloseTime: 1755000000,
        ledgerRetentionWindow: 120960,
      },
    },
  });
}

test.beforeEach(async ({ page }) => {
  newest = 64000001;
  await blockLiveHosts(page);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, horizonHandler);
  }
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, lowHealthRoute);
  }
  await page.route(INDEXER, (route) =>
    route.fulfill({
      json: busiest(5, [
        { contract: C1, calls: 376764, function: "transfer" },
        { contract: C2, calls: 1200, function: "a_function_with_a_long_name" },
      ]),
    }),
  );
});

const panel = (page: Page, title: string) =>
  page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name: title }),
  });

/** A fact by its name: the row of the list that it stands in. */
const fact = (page: Page, name: string) =>
  page.getByText(name, { exact: true }).locator("xpath=ancestor::div[1]");

test("the start page lists the newest ledgers and what one of them did", async ({
  page,
}) => {
  await page.goto("/");

  const latest = panel(page, "Latest ledgers");
  for (const sequence of ["64,000,000", "64,000,001", "64,000,002"]) {
    await expect(
      latest.getByRole("row", { name: `${sequence} 200 20` }),
    ).toBeVisible();
  }

  const happening = panel(page, "What is happening");
  await expect(
    happening.getByRole("link", { name: /^Ledger 64,000,00[01]$/ }),
  ).toBeVisible();
  for (const kind of ["Payments 1", "Contract calls 1", "Failed 1"]) {
    await expect(happening.getByRole("button", { name: kind })).toBeVisible();
  }
  const row = happening.getByRole("row");
  await expect(row.filter({ hasText: "sent" })).toContainText("12.5");
  await expect(row.filter({ hasText: "called" })).toContainText(
    /transfer.*CDLZ\.\.\.CYSC/,
  );
  await expect(happening.locator(`a[href="/tx/${AAAA}"]`)).toBeVisible();

  // what failed is no example of what goes on, but it is one click away
  await expect(row.filter({ hasText: "offer" })).toHaveCount(0);
  await happening.getByRole("button", { name: "Failed 1" }).click();
  await expect(row.filter({ hasText: "US\uFFFDDC" })).toBeVisible();
  await expect(row).toHaveCount(2);

  // a hash of the wrong shape never becomes a link
  await expect(page.locator('a[href*="gggg"]')).toHaveCount(0);
});

test("the numbers say how the network is doing", async ({ page }) => {
  await page.goto("/");

  await expect(fact(page, "Typical fee")).toContainText("0.000025 XLM");
  // five and six seconds between the three ledgers
  await expect(fact(page, "New ledger every")).toContainText("5.5s");
  await expect(fact(page, "Success rate")).toContainText("90%");
  // 540 operations, and the forty calls take none of the room for 1,000
  await expect(fact(page, "Network load")).toContainText("50%");
  // 23 hours at 0.1 and the last one at 0.11
  await expect(fact(page, "XLM traded in 24 hours")).toContainText(
    "2,410 USDC",
  );
  // 50 billion that can be moved, at 0.11
  await expect(fact(page, "Value of all XLM")).toContainText(
    "5.5 billion USDC",
  );
});

test("shows what XLM and the best known tokens cost", async ({ page }) => {
  await page.goto("/");

  const price = fact(page, "XLM price");
  await expect(price).toContainText("0.11 USDC");
  await expect(price).toContainText("+10% in 24 hours");

  const token = (code: string) =>
    panel(page, "Tokens").getByRole("row", {
      name: new RegExp(`^${code} G`),
    });
  await expect(token("USDC")).toContainText("2,410");
  await expect(token("EURC")).toContainText("1.2");
  await expect(token("EURC")).toContainText("-4%");
  // traded for XLM, and XLM itself went up
  await expect(token("AQUA")).toContainText("0.00022");
  await expect(token("AQUA")).toContainText("+10%");
  // nobody traded this one, which is no reason to wait for it
  await expect(token("SHX")).toContainText("----");

  await token("EURC").getByRole("link").click();
  await expect(page).toHaveURL(/\/asset\/EURC-G/);
});

test("a line answers for the point under the pointer, or the keys", async ({
  page,
}) => {
  await page.goto("/");
  const price = page.getByRole("slider", { name: /^Price of XLM/ });
  await expect(price).toHaveAttribute("aria-valuetext", /^0\.11 USDC, /);
  await price.focus();
  await page.keyboard.press("Home");
  await expect(price).toContainText("0.1 USDC");
  await price.blur();
  await expect(price).not.toContainText("USDC");

  const ledgers = page.getByRole("slider", {
    name: "Transactions in each of the latest ledgers",
  });
  await expect(ledgers).toHaveAttribute("aria-valuemax", "2");
  await ledgers.hover(); // the middle one of three
  await expect(ledgers).toContainText("200 transactions, 20 failed");
  await expect(ledgers).toContainText("Ledger 64,000,001, ");
  await ledgers.click();
  await expect(page).toHaveURL("/ledger/64000001");
});

test("names the contracts that are called the most", async ({ page }) => {
  await labelWith(page, {
    names: [
      { address: C1, name: "Swap router", kind: "service", source: SOURCE },
    ],
  });
  await page.goto("/");

  const contracts = panel(page, "Most used contracts");
  await expect(contracts).toContainText("in 24 hours");
  await expect(contracts.getByRole("row").nth(1)).toHaveText(
    "Swap routertransfer376,764",
  );
  await expect(contracts.getByRole("row").nth(2)).toContainText(
    /^CCW6\.\.\.MI75a_function/,
  );
  await contracts.getByRole("link", { name: "Swap router" }).click();
  await expect(page).toHaveURL(`/contract/${C1}`);
});

test("a page opened from far down begins at its top, and going back finds the place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto("/");
  const contract = panel(page, "Most used contracts").locator(
    `a[href="/contract/${C1}"]`,
  );
  const place = () => page.evaluate(() => window.scrollY);
  await contract.scrollIntoViewIfNeeded();
  expect(await place()).toBeGreaterThan(600);

  await contract.click();
  await expect(
    page.getByRole("heading", { name: "Contract", exact: true }),
  ).toBeVisible();
  expect(await place()).toBe(0);

  await page.goBack();
  await expect(contract).toBeInViewport();
});

test("says when the count of calls is late, empty, or missing", async ({
  page,
}) => {
  const contracts = panel(page, "Most used contracts");
  // an hour is counted once it is over, and that takes a while as well
  for (const [minutesAgo, said] of [
    [115, "in 24 hours"],
    [125, "24 hours up to 2h ago"],
  ] as const) {
    await page.route(INDEXER, (route) =>
      route.fulfill({
        json: busiest(minutesAgo, [
          { contract: C1, calls: 7, function: "transfer" },
        ]),
      }),
    );
    await page.goto("/");
    await expect(contracts).toContainText(said);
  }

  await page.route(INDEXER, (route) => route.fulfill({ json: busiest(5, []) }));
  await page.reload();
  await expect(contracts).toContainText("Nobody called a contract.");

  let isDown = true;
  await page.route(INDEXER, (route) =>
    isDown ? route.abort() : route.fallback(),
  );
  await page.reload();
  await expect(contracts).toContainText(
    "Could not load the most used contracts.",
  );
  isDown = false;
  await contracts.getByRole("button", { name: "Try again now" }).click();
  await expect(contracts).toContainText("Nobody called a contract.");
});

test("whoever comes back is told that the count is late once that is known", async ({
  page,
}) => {
  await page.clock.install();
  const answer = busiest(5, [{ contract: C1, calls: 7, function: "transfer" }]);
  let [isCounted, count] = wait();
  let asked = 0;
  await page.route(INDEXER.replace("**", "**/busiest"), async (route) => {
    asked += 1;
    await isCounted;
    await route.fulfill({ json: answer });
  });
  const contracts = panel(page, "Most used contracts");
  count();
  await page.goto("/");
  await expect(contracts).toContainText("in 24 hours");

  [isCounted, count] = wait();
  await comeBackAfter(page, "05:00:00");
  await expect.poll(() => asked).toBe(2);
  await expect(contracts).toContainText("in 24 hours");
  count();
  await expect(contracts).toContainText("24 hours up to 5h ago");

  // nothing changes by itself on a page that was stopped
  await page.getByRole("button", { name: "Pause" }).click();
  await comeBackAfter(page, "05:00:00");
  await page.clock.runFor(60_000);
  expect(asked).toBe(2);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => asked).toBe(3);
});

test("lists fit a phone while they load", async ({ page }) => {
  for (const pattern of [...HORIZON_PROVIDERS, INDEXER]) {
    await page.route(pattern, () => {}); // no answer
  }
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  for (const title of ["Latest ledgers", "Most used contracts"]) {
    await expect(panel(page, title).getByRole("table")).toBeVisible();
  }
  expect(await sideways(page)).toEqual([]);

  // what is stacked here has bars to be seen as well
  const row = panel(page, "What is happening").locator("tbody tr").first();
  const bars = await row.locator("[data-slot=skeleton]").all();
  expect(bars).toHaveLength(3);
  for (const bar of bars) {
    await expect(bar).toBeVisible();
  }
});

test("offers somewhere to begin, by names from the list only", async ({
  page,
}) => {
  await labelWith(page, {
    names: [
      { address: KRAKEN, name: "Kraken", kind: "exchange", source: SOURCE },
    ],
  });
  await page.goto("/");
  const start = page.getByText("Take a look at").locator("..");
  await expect(start.getByRole("link")).toHaveText(["XLM", "USDC", "Kraken"]);
  await start.getByRole("link", { name: "Kraken" }).click();
  await expect(page).toHaveURL(`/account/${KRAKEN}`);
});

test("leads to contracts and projects, on a phone without the header", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "See more contracts" }).click();
  await expect(page).toHaveURL("/contracts");

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  const start = page.getByText("Take a look at").locator("..");
  await expect(start.getByRole("link")).toHaveText([
    "XLM",
    "USDC",
    "Contracts",
    "Projects",
  ]);
  await start.getByRole("link", { name: "Contracts" }).click();
  await expect(page).toHaveURL("/contracts");
  await page.goBack();
  await start.getByRole("link", { name: "Projects" }).click();
  await expect(page).toHaveURL("/projects");
});

test("without prices the page still says everything else", async ({ page }) => {
  let isDown = true;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      isDown && route.request().url().includes("/trade_aggregations")
        ? route.abort()
        : route.fallback(),
    );
  }
  await page.goto("/");
  await expect(page.getByText("Could not load the price.")).toBeVisible();
  await expect(fact(page, "Value of all XLM")).toContainText("-");
  await expect(fact(page, "Network load")).toContainText("50%");
  await expect(
    page.getByRole("link", { name: "64,000,001", exact: true }),
  ).toBeVisible();

  isDown = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(
    page.getByRole("slider", { name: /^Price of XLM/ }),
  ).toBeVisible();
});

const latestStat = (page: Page) => fact(page, "Latest ledger");

test("the newest ledger comes in by itself", async ({ page }) => {
  await page.goto("/");
  await expect(latestStat(page)).toContainText("64,000,002", {
    timeout: 15000,
  });
});

test("the ring counts from the arrival of a ledger and never freezes", async ({
  page,
}) => {
  await page.goto("/");

  // settle on the streamed head first so no further remount lands mid-sample
  await expect(latestStat(page)).toContainText("64,000,002", {
    timeout: 15000,
  });
  // the ledger closed months before it got here
  await expect(
    page.getByRole("img", { name: /^[0-2] seconds waiting/ }),
  ).toBeVisible();

  const ring = page.locator("circle.ring-progress");
  const offsetOf = () =>
    ring.evaluate((el) => parseFloat(getComputedStyle(el).strokeDashoffset));

  await page.waitForTimeout(700); // past the lap-completion and tail-drain sweeps
  const first = await offsetOf();
  await page.waitForTimeout(1000);
  const second = await offsetOf();

  expect(second).toBeGreaterThan(0); // frozen full would sit at 0
  expect(first).toBeGreaterThan(second); // frozen empty would not move
});

test("a ledger that takes too long is late, or the connection is gone", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await expect(latestStat(page)).toContainText("64,000,002");
  await expect(latestStat(page)).toContainText("transactions a second");

  await page.clock.runFor(26_000);
  await expect(latestStat(page)).toContainText("the next one is late");

  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => route.abort());
  }
  await page.clock.runFor(16_000);
  await expect(latestStat(page)).toContainText("connection lost, trying again");
});

test("one switch stops everything that moves, and another look is up to date", async ({
  page,
}) => {
  await page.goto("/");
  await expect(latestStat(page)).toContainText("64,000,002");
  await expect(page.getByRole("slider", { name: /^Price/ })).toBeVisible();

  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("paused", { exact: true })).toBeVisible();
  await expect(page.locator("circle.ring-progress")).toHaveCount(0);

  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  newest = 64000009;
  await page.waitForTimeout(1500);
  expect(asked).toEqual([]);
  await expect(page.getByText("64,000,009")).toHaveCount(0);

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("64,000,009").first()).toBeVisible();
  await expect(page.locator("circle.ring-progress")).toBeVisible();
});

test("the list holds still under the pointer and catches up later", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const first = panel(page, "Latest ledgers").getByRole("row").nth(1);
  await expect(first).toContainText("64,000,002");

  await first.hover();
  newest = 64000009;
  await page.clock.runFor(31_000); // long enough to notice a silent stream
  await expect(latestStat(page)).toContainText("64,000,009");
  await expect(first).toContainText("64,000,002");

  await page.mouse.move(2, 2);
  newest = 64000012;
  await page.clock.runFor(31_000);
  await expect(first).toContainText("64,000,012");
});

test("a quiet network is looked at again", async ({ page }) => {
  let latest = OPERATIONS.slice(2, 3);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname === "/operations") {
        return route.fulfill(recordsOf(latest));
      }
      if (pathname !== "/ledgers") {
        return route.fallback();
      }
      const isStream = searchParams.get("cursor") === "now";
      return isStream
        ? route.abort()
        : route.fulfill(
            recordsOf(
              [newest, newest - 1].map((sequence) => ({
                ...ledger(sequence, "2026-08-23T19:30:05Z"),
                successful_transaction_count: 0,
                failed_transaction_count: 0,
                operation_count: 0,
                tx_set_operation_count: 0,
              })),
            ),
          );
    });
  }
  await page.clock.install();
  await page.goto("/");
  const happened = panel(page, "What happened last");
  await expect(happened.getByRole("row")).toHaveCount(2);

  latest = OPERATIONS.slice(2);
  newest = 64000019;
  await page.clock.runFor(31_000);
  await expect(happened.getByRole("row")).toHaveCount(3);
});

test("a page without any answer says so and recovers", async ({ page }) => {
  let isDown = true;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      isDown ? route.abort() : route.fallback(),
    );
  }
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Could not load the latest ledgers" }),
  ).toBeVisible();
  // the network can be fine while the servers in front of it are not
  await expect(
    page.getByText("That says nothing about the network."),
  ).toBeVisible();

  isDown = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(
    page.getByRole("link", { name: "64,000,001", exact: true }),
  ).toBeVisible();
});

test.describe("on a network where hardly anything happens", () => {
  const quiet = (sequence: number) => ({
    ...ledger(sequence, "2026-08-23T19:30:05Z"),
    successful_transaction_count: 0,
    failed_transaction_count: 0,
    operation_count: 0,
    tx_set_operation_count: 0,
  });

  async function openFuturenet(page: Page, operations: object[]) {
    await page.route("https://horizon-futurenet.stellar.org/**", (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (searchParams.get("cursor") === "now") {
        return route.fulfill(sse([]));
      }
      return route.fulfill(
        recordsOf(
          pathname === "/operations"
            ? operations
            : [quiet(500), quiet(499), quiet(498)],
        ),
      );
    });
    await page.route("https://rpc-futurenet.stellar.org/**", lowHealthRoute);
    await page.goto("/?network=futurenet");
  }

  test("the last transactions stand in for a busy ledger", async ({ page }) => {
    await openFuturenet(page, OPERATIONS.toReversed());
    await expect(
      page.getByRole("heading", { name: "See what's happening on Futurenet" }),
    ).toBeVisible();
    await expect(
      page.getByText("A free Stellar futurenet explorer."),
    ).toBeVisible();
    const last = panel(page, "What happened last");
    await expect(last.getByRole("row").nth(1)).toBeVisible();
    await expect(
      panel(page, "Latest ledgers").getByRole("row", { name: "500 0 0" }),
    ).toBeVisible();
    // no transaction, so none that went through and none that failed
    await expect(fact(page, "Success rate")).toContainText(/-$/);
    await expect(fact(page, "Network load")).toContainText("<1%");
    await expect(fact(page, "Protocol")).toContainText("27");
    // coins of a network for tests are worth nothing, and the page says so
    await expect(page.getByText("Coins here are worth nothing.")).toBeVisible();
    for (const missing of ["XLM price", "Tokens", "Most used contracts"]) {
      await expect(page.getByText(missing)).toHaveCount(0);
    }
    await expect(page.locator('a[href^="/contracts"]')).toHaveCount(0);
  });

  test("and when there is none at all, that is said", async ({ page }) => {
    await openFuturenet(page, []);
    await expect(
      page.getByText("Nothing has happened on Futurenet yet."),
    ).toBeVisible();
  });
});

test("the start page says what the site is", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("A free Stellar block explorer.")).toBeVisible();
  await expect(page).toHaveTitle(/^Stellar block explorer /);
});
