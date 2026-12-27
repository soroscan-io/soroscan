import { expect, test, type Route } from "@playwright/test";
import {
  blockLiveHosts,
  HORIZON_PROVIDERS,
  RPC_PROVIDERS,
  sideways,
} from "./hermetic";

function rpcRoute(latestLedger: number) {
  return (route: Route) => {
    const request = route.request().postDataJSON() as {
      id: number;
      method: string;
    };
    if (request.method === "getFeeStats") {
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id: request.id,
          result: { inclusionFee: { p50: "250" } },
        },
      });
    }
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: request.id,
        result: {
          status: "healthy",
          latestLedger,
          latestLedgerCloseTime: 1756000000,
          oldestLedger: latestLedger - 120960,
          oldestLedgerCloseTime: 1755000000,
          ledgerRetentionWindow: 120960,
        },
      },
    });
  };
}

function ledger(sequence: number) {
  return {
    sequence,
    hash: "ab".repeat(32),
    closed_at: new Date(Date.UTC(2026, 7, 23) + sequence * 5000).toISOString(),
    successful_transaction_count: 180,
    failed_transaction_count: 20,
    operation_count: 400,
    protocol_version: 27,
    paging_token: String(sequence),
  };
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/ledgers?order=desc")
        ? route.fulfill({
            json: {
              _embedded: { records: [ledger(64000001), ledger(64000000)] },
            },
          })
        : route.abort(),
    );
  }
});

test("shows the newest ledger that the first provider knows", async ({
  page,
}) => {
  await page.route(RPC_PROVIDERS[0], rpcRoute(64123456));

  await page.goto("/");

  await expect(page.getByRole("link", { name: "soroscan" })).toBeVisible();
  await expect(page.getByText("64,123,456")).toBeVisible();
});

test("fails over to the next provider when the first is down", async ({
  page,
}) => {
  await page.route(RPC_PROVIDERS[0], (route) => route.abort());
  await page.route(RPC_PROVIDERS[1], rpcRoute(64999999));

  await page.goto("/");

  await expect(page.getByText("64,999,999")).toBeVisible();
  await expect(page.getByText("0.000025 XLM")).toBeVisible();
});

test("without any provider of rpc the rest still works", async ({ page }) => {
  await page.goto("/");

  const newest = page.getByText("Latest ledger", { exact: true }).locator("..");
  await expect(newest).toContainText("64,000,001");
  await expect(
    page.getByText("Typical fee", { exact: true }).locator("../.."),
  ).toHaveText(/-$/);
});

for (const width of [320, 360, 390]) {
  for (const network of ["mainnet", "testnet", "futurenet"]) {
    test(`a finger can hit every header control at ${width}px on ${network}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/ledger/5?network=${network}`);

      const header = page.getByRole("banner");
      for (const name of [/Search/, /Switch network/, /Switch to the/]) {
        const control = header.getByRole("button", { name });
        await expect(control).toBeInViewport({ ratio: 1 });
        const box = await control.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(32);
        expect(box?.height).toBeGreaterThanOrEqual(32);
      }
      expect(await sideways(page)).toEqual([]);
    });
  }
}

test("the start page has one search field, not a second one above it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("combobox", { name: "Search" })).toBeInViewport({
    ratio: 1,
  });
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Search" }),
  ).toHaveCount(0);
});

for (const network of ["testnet", "futurenet"]) {
  test(`a ${network} page names its own site as canonical`, async ({
    page,
  }) => {
    await page.goto(`/ledger/5?network=${network}`);

    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://${network}.soroscan.io/ledger/5`,
    );
  });
}

test("the API is linked at the top where there is room, and at the bottom", async ({
  page,
}) => {
  await page.goto("/");
  const link = { name: "API", exact: true };
  const top = page.getByRole("banner").getByRole("link", link);
  const bottom = page.getByRole("contentinfo").getByRole("link", link);
  await expect(top).toHaveAttribute("href", "https://api.soroscan.io");
  await expect(bottom).toHaveAttribute("href", "https://api.soroscan.io");

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(top).toBeHidden();
  await expect(bottom).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?network=testnet");
  await expect(bottom).toBeVisible();
  await expect(top).toHaveCount(0);
});
