import { expect, test, type Page } from "@playwright/test";
import { blockLiveHosts, HORIZON_PROVIDERS } from "./hermetic";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";

const LEDGER = {
  sequence: 64000123,
  hash: "ab".repeat(32),
  closed_at: "2026-08-24T10:00:00Z",
  successful_transaction_count: 1,
  failed_transaction_count: 0,
  operation_count: 1,
  protocol_version: 27,
  paging_token: "1",
};

const PAYMENT = {
  id: "1",
  paging_token: "1",
  transaction_hash: "beef".repeat(16),
  transaction_successful: true,
  type: "payment",
  source_account: G,
  from: G,
  to: G,
  amount: "5.0000000",
  asset_type: "native",
  created_at: "2026-08-24T10:00:00Z",
};

async function serveLedger(page: Page) {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.fulfill({
        json: route.request().url().includes("/operations")
          ? { _embedded: { records: [PAYMENT] } }
          : LEDGER,
      }),
    );
  }
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
});

test("that nobody answers is not the same as that nothing is there", async ({
  page,
}) => {
  await page.goto("/ledger/64000123");
  await expect(
    page.getByRole("heading", { name: "Could not load this ledger" }),
  ).toBeVisible();
  await expect(
    page.getByText("That says nothing about this ledger."),
  ).toBeVisible();

  await serveLedger(page);
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(page.getByText("sent")).toBeVisible();
});

test("a page keeps trying by itself", async ({ page }) => {
  await page.clock.install();
  await page.goto("/ledger/64000123");
  await expect(
    page.getByRole("heading", { name: "Could not load this ledger" }),
  ).toBeVisible();

  await serveLedger(page);
  await page.clock.runFor(31_000);
  await expect(page.getByText("sent")).toBeVisible();
});

test("asking again moves nothing until there is an answer", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto(`/account/${G}`);
  await page.getByRole("button", { name: "Try again now" }).focus();

  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, () => undefined); // never answers
  }
  await page.clock.runFor(31_000);
  await expect(
    page.getByRole("button", { name: "Trying again" }),
  ).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Could not load this account" }),
  ).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
});

test("says when the servers refuse a visitor for asking too often", async ({
  page,
}) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.fulfill({ status: 429, json: {} }),
    );
  }
  await page.goto("/ledger/64000123");
  await expect(
    page.getByText("they refuse more requests from your connection"),
  ).toBeVisible();
});

test("says once for the page that it is offline, or that it takes long", async ({
  page,
  context,
}) => {
  await serveLedger(page);
  await page.clock.install();
  await page.goto("/ledger/64000123");
  await expect(page.getByText("sent")).toBeVisible();
  const notice = page.getByText("You are offline.");
  await context.setOffline(true);
  await expect(notice).toBeVisible();
  await context.setOffline(false);
  await expect(notice).toHaveCount(0);

  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, () => undefined); // never answers
  }
  await page.goto(`/account/${G}`);
  const slow = page.getByText("Still loading.");
  await page.clock.runFor(5000);
  await expect(slow).toHaveCount(0);
  await page.clock.runFor(4000);
  await expect(slow).toBeVisible();
});

test("a page that breaks says so instead of staying white", async ({
  page,
}) => {
  await serveLedger(page);
  // what a browser does that is too old for this site
  await page.addInitScript(() => {
    Array.prototype.toSorted = () => {
      throw new Error("not a function");
    };
  });
  await page.goto("/ledger/64000123");
  await expect(
    page.getByRole("heading", { name: "This page broke" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Go to the start page" }).click();
  await expect(page).toHaveURL("/");
});

test("without javascript the page says what is missing", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  const reason = page.locator("noscript p");
  await expect(reason).toBeVisible();
  await expect(reason).toContainText("that takes JavaScript");
  await context.close();
});
