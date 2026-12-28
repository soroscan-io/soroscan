import { expect, test, type Page, type Route } from "@playwright/test";
import cases from "../src/lib/archive/ledgers.cases.json" with { type: "json" };
import { batch } from "../src/lib/archive/ledgers.fixture";
import {
  blockLiveHosts,
  HORIZON_PROVIDERS,
  INDEXER,
  LEDGER_ARCHIVE,
  RPC_PROVIDERS,
} from "./hermetic";

const NEWEST = 66_200_000;
const OLDEST = 60_000_000; // that the public servers still have

const TRADES = 12_761_110;
const TRADE =
  "37cab32fa2e7ea9c3e197f468b100b44de1efa4973be567a65d0e429f29a8cfb"; // in it
const FIRST =
  "3389e9f0f1a65f19736cacf544c2e825313e8447f569233bb8db39aa607c8889";
const UNKNOWN = "ab".repeat(32);

const title = (page: Page) => page.getByRole("heading", { level: 1 });

/** Horizon keeps only the last years, and says so for all before them. */
function horizonOfToday(route: Route) {
  const { pathname } = new URL(route.request().url());
  if (pathname === "/ledgers") {
    const record = {
      sequence: OLDEST,
      hash: "0d".repeat(32),
      closed_at: "2025-12-28T10:00:00Z",
    };
    return route.fulfill({ json: { _embedded: { records: [record] } } });
  }
  return pathname.startsWith("/ledgers/")
    ? route.fulfill({ status: 410, json: { status: 410 } })
    : route.fulfill({ status: 404, json: { status: 404 } });
}

/** The archive with the ledgers of the fixture. Tells which were read. */
async function openArchive(page: Page) {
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

/** An index that knows these transactions, and every ledger up to the last. */
async function openIndex(
  page: Page,
  places: Record<string, number[]>,
  lastLedger = NEWEST,
) {
  await page.route(`${INDEXER.slice(0, -2)}transactions/*/ledgers`, (route) => {
    const [, , hash] = new URL(route.request().url()).pathname.split("/");
    return route.fulfill({
      json: {
        ledgers: places[hash] ?? [],
        first_ledger: 3,
        last_ledger: lastLedger,
      },
    });
  });
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, horizonOfToday);
  }
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { id, method } = route.request().postDataJSON() as {
        id: number;
        method: string;
      };
      const result =
        method === "getHealth"
          ? {
              status: "healthy",
              latestLedger: NEWEST,
              latestLedgerCloseTime: 1_798_400_000,
              oldestLedger: NEWEST - 120_960,
              oldestLedgerCloseTime: 1_797_800_000,
              ledgerRetentionWindow: 120_960,
            }
          : { status: "NOT_FOUND", latestLedger: NEWEST };
      return route.fulfill({ json: { jsonrpc: "2.0", id, result } });
    });
  }
});

test("an old ledger and what is in it come from one file", async ({ page }) => {
  const read = await openArchive(page);

  await page.goto(`/ledger/${TRADES}`);

  await expect(title(page)).toHaveText("Ledger 12,761,110");
  await expect(page.getByText("3 succeeded, 1 failed")).toBeVisible();
  await expect(page.getByText("contracts came in 2024")).toBeVisible();

  const way = page.locator(`a[href*="${TRADE}"]`).first();
  await expect(way).toHaveAttribute("href", `/tx/${TRADE}?ledger=${TRADES}`);
  await way.click();

  await expect(title(page)).toHaveText("Transaction succeeded");
  await page.getByRole("tab", { name: /Balance changes/ }).click();
  await expect(page).toHaveURL(
    `/tx/${TRADE}?ledger=${TRADES}&tab=balance-changes`,
  );
  await expect(page.getByRole("tabpanel").getByRole("row")).not.toHaveCount(0);
  expect(read).toEqual([TRADES]);
});

test("an archive that does not answer is not taken for an empty one", async ({
  page,
}) => {
  await page.goto(`/ledger/${TRADES}`);

  await expect(
    page.getByRole("heading", { name: "Could not load this ledger" }),
  ).toBeVisible();
  await expect(page.getByText("older than the records")).toHaveCount(0);
});

test("the first ledger says why it has no record", async ({ page }) => {
  await page.goto("/ledger/1");

  await expect(
    page.getByRole("heading", { name: "The ledger that Stellar began with" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open ledger 2" }).click();
  await expect(page).toHaveURL("/ledger/2");
});

test("the first transaction there was is found by its hash alone", async ({
  page,
}) => {
  const read = await openArchive(page);
  await openIndex(page, { [FIRST]: [3] });

  await page.goto(`/tx/${FIRST}`);

  await expect(title(page)).toHaveText("Transaction succeeded");
  await expect(
    page.getByText("Sep 30, 2015, 17:15:54 UTC").first(),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Operations 3" })).toBeVisible();
  await page.getByRole("tab", { name: /Balance changes/ }).click();
  await expect(page.getByRole("tabpanel").getByRole("row")).not.toHaveCount(0);
  expect(read).toEqual([3]);
});

test("another transaction is never shown in place of the one asked for", async ({
  page,
}) => {
  const read = await openArchive(page);
  await openIndex(page, { [UNKNOWN]: [TRADES] });

  await page.goto(`/tx/${UNKNOWN}`);

  await expect(
    page.getByRole("heading", { name: "This transaction cannot be found" }),
  ).toBeVisible();
  // every ledger was looked through, so it is not among the old ones
  await expect(page.getByText("There are two ways")).toBeVisible();
  await expect(page.getByText("It is older than")).toHaveCount(0);
  expect(read).toEqual([TRADES]);
});

test("ledgers that nobody looked through leave the third way open", async ({
  page,
}) => {
  await openArchive(page);
  await openIndex(page, {}, OLDEST - 2);

  await page.goto(`/tx/${UNKNOWN}`);

  await expect(page.getByText("There are three ways")).toBeVisible();
  await expect(
    page.getByText(/It is older than .* Dec 28, 2025/),
  ).toBeVisible();
});

test("without the index an old transaction is missing like before", async ({
  page,
}) => {
  const read = await openArchive(page);

  await page.goto(`/tx/${FIRST}`);

  await expect(page.getByText("There are three ways")).toBeVisible();
  await expect(page.getByText("It is older than")).toBeVisible();
  expect(read).toEqual([]);
});

test("a ledger that is named but cannot be read is no answer", async ({
  page,
}) => {
  await openIndex(page, { [FIRST]: [3] });

  await page.goto(`/tx/${FIRST}`);

  await expect(
    page.getByRole("heading", { name: "Could not load this transaction" }),
  ).toBeVisible();
  await expect(page.getByText("cannot be found")).toHaveCount(0);
});
