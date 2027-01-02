import { expect, test, type Locator, type Page } from "@playwright/test";
import * as xdr from "@stellar/stellar-sdk/xdr";
import {
  contractAddress,
  instance,
  ownCode,
  pair,
  symbol,
} from "../src/lib/ledger-entry.fixture";
import {
  blockLiveHosts,
  contractOf,
  countCalls,
  countsOf,
  INDEXER,
  keepInLedger,
  labelWith,
  RPC_PROVIDERS,
  sideways,
} from "./hermetic";

const { ScVal } = xdr;
const [BACKSTOP, RUNNER, FIXED, NEWEST, OLD, VAULT, SMALL] = [
  1, 2, 3, 4, 5, 6, 7,
].map(contractOf);
const HASH = "a".repeat(64);
const LENDING = Uint8Array.from(
  Buffer.from(
    "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e",
    "hex",
  ),
);

const pool = (contract: string, status: number) =>
  instance(contract, ownCode(LENDING), [
    pair(symbol("Admin"), ScVal.scvAddress(contractAddress(RUNNER))),
    pair(
      symbol("Config"),
      ScVal.scvMap([pair(symbol("status"), ScVal.scvU32(status))]),
    ),
  ]);
const switched = (contract: string, isPaused: boolean) =>
  instance(contract, ownCode(), [
    pair(ScVal.scvVec([symbol("Paused")]), ScVal.scvBool(isPaused)),
  ]);

const named = (address: string, name: string, tags?: string[]) => ({
  address,
  name,
  kind: "protocol",
  source: "https://lend.example",
  project: "lend",
  tags,
});

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await labelWith(page, {
    names: [
      named(BACKSTOP, "Lend backstop"),
      named(FIXED, "Lend fixed pool", ["pool"]),
      named(OLD, "Lend old pool", ["pool", "old"]),
      named(VAULT, "Lend vault"),
    ],
    projects: [
      { id: "lend", name: "Lend", kind: "defi", about: "People lend here." },
    ],
  });
  await page.route(INDEXER, (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === "/contracts/figures") {
      // a pool that the list does not have yet
      const lending = { reserves: [] };
      return route.fulfill({
        json: {
          figures: [
            [NEWEST, "Fixed v2.1"],
            [SMALL, "Test"],
          ].map(([contract, name]) => ({
            contract,
            of: BACKSTOP,
            name,
            taken_at: "2027-01-02T00:00:00Z",
            ledger: 100,
            kind: "lending",
            lending,
          })),
        },
      });
    }
    if (pathname === "/contracts/value") {
      const part = (contract: string, usd: string) => ({
        contract,
        of: BACKSTOP,
        asset: VAULT,
        amount: "1000",
        usd,
      });
      return route.fulfill({
        json: {
          values: [
            {
              at: "2027-01-02T00:00:00Z",
              parts: [part(NEWEST, "1000"), part(SMALL, "1")],
              unpriced: [],
            },
          ],
        },
      });
    }
    if (
      pathname === `/contracts/${RUNNER}/transactions` &&
      searchParams.get("function") === "set_status"
    ) {
      return route.fulfill({
        json: {
          transactions: [
            {
              tx_hash: HASH,
              ledger: 100,
              closed_at: "2027-01-01T21:39:57Z",
              function: "set_status",
              args: [NEWEST, 2],
              fee_charged: "100",
            },
          ],
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: "nothing" } });
  });
  await countCalls(page, (contracts, period) =>
    countsOf(contracts, [], period),
  );
});

const signs = (place: Page | Locator) =>
  place.getByRole("button", { name: /^Paused: / });
const rowOf = (page: Page, title: string, name: string) =>
  page
    .locator('[data-slot="panel"]', {
      has: page.getByRole("heading", { name: title, exact: true }),
    })
    .getByRole("row")
    .filter({ hasText: name });

test("a contract that is paused has a sign beside its name", async ({
  page,
}) => {
  await keepInLedger(page, [
    pool(FIXED, 4),
    pool(NEWEST, 2),
    pool(SMALL, 0),
    switched(VAULT, false),
  ]);
  await page.goto("/project/lend");
  const sign = signs(rowOf(page, "Lending pools", "Fixed v2.1"));
  await sign.click();
  await expect(page.getByRole("tooltip")).toHaveText(
    /^No new loans, paused .* ago\. You can still take your money out and pay back loans\.$/,
  );
  await expect(
    rowOf(page, "Contracts", "Lend fixed pool").getByRole("button", {
      name: "Paused: No new loans or deposits",
    }),
  ).toBeVisible();
  // one in each list, and none for those that work
  await expect(signs(page)).toHaveCount(2);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await sideways(page)).toEqual([]);
  await expect(
    page
      .getByRole("main")
      .getByRole("button", { name: "What is paused, and what still works?" }),
  ).toBeVisible();
});

test("a project without a paused contract has no sign", async ({ page }) => {
  await keepInLedger(page, [
    pool(FIXED, 1),
    pool(NEWEST, 0),
    switched(VAULT, false),
  ]);
  const isRead = page.waitForResponse(
    (response) =>
      response.request().postData()?.includes("getLedgerEntries") ?? false,
  );
  await page.goto("/project/lend");
  await isRead;
  await expect(page.getByText("Lend vault").first()).toBeVisible();
  await expect(signs(page)).toHaveCount(0);
});

test("a project says when it could not find out", async ({ page }) => {
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, (route) => route.fulfill({ status: 500 }));
  }
  await page.goto("/project/lend");
  await expect(
    page.getByText("Could not load whether anything is paused."),
  ).toBeVisible({ timeout: 30_000 });
});

test("a paused pool says so above the rest, and since when", async ({
  page,
}) => {
  await keepInLedger(page, [pool(NEWEST, 2)]);
  await page.goto(`/contract/${NEWEST}`);
  await expect(
    page.getByText(/^No new loans right now\. Paused .* pay back loans\.$/),
  ).toBeVisible();
  await expect(page.locator(`a[href="/tx/${HASH}"]`)).toBeVisible();
  await expect(
    page
      .getByRole("main")
      .getByRole("button", { name: "What is paused, and what still works?" }),
  ).toBeVisible();
});

test("a contract that is not paused says that among its facts", async ({
  page,
}) => {
  await keepInLedger(page, [switched(VAULT, false)]);
  await page.goto(`/contract/${VAULT}`);
  await expect(
    page.locator("dl > div", { hasText: /^Status/ }).locator("dd"),
  ).toHaveText("Not paused");
  await expect(
    page.getByText("What is paused, and what still works?"),
  ).toHaveCount(0);
});
