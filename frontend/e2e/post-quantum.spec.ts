import { expect, test, type Page } from "@playwright/test";
import {
  ACTIVITY,
  activityOf,
  blockLiveHosts,
  contractOf,
  labelWith,
  POST_QUANTUM,
  postQuantumOf,
  sideways,
} from "./hermetic";

const [WALLET, OTHER, THIRD, FOURTH, CHECKER] = [1, 2, 3, 4, 5];
const hashOf = (number: number) => `${number}c`.repeat(32);

const SIGNED = [
  { by: WALLET, contract: 9, name: "transfer", type: "ml_dsa_87" },
  { by: OTHER, contract: OTHER, name: "rotate_key", type: "ml_dsa_65" },
  { by: WALLET, contract: 9, name: "transfer", type: "ml_dsa_44" },
  // it made a new contract
  { by: THIRD, type: "ml_dsa_65" },
  { by: FOURTH, contract: FOURTH, name: "set_limit", type: "ml_dsa_65" },
].map((signed, index) => ({
  ...signed,
  hash: hashOf(index + 1),
  at: `2026-12-${25 - index}T10:00:00Z`,
}));
const USE = postQuantumOf(SIGNED, [OTHER, THIRD, CHECKER]);

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await page.clock.install({ time: new Date("2026-12-26T10:00:00Z") });
  await labelWith(page, {
    names: [
      {
        address: contractOf(WALLET),
        name: "Safe wallet",
        kind: "service",
        source: "https://github.com/soroscan-io/directory",
      },
    ],
  });
  await page.route(POST_QUANTUM, (route) => route.fulfill({ json: USE }));
  await page.route(ACTIVITY, (route) =>
    route.fulfill({
      json: activityOf("day", [
        { contract: contractOf(9), name: "transfer", calls: 300, before: 200 },
      ]),
    }),
  );
});

const rows = (page: Page) => page.locator("tbody").getByRole("row");
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 2, name, exact: true });

test("the page of contracts shows who signed last, and leads to all", async ({
  page,
}) => {
  await page.goto("/contracts");
  const section = page.locator('[data-slot="panel"]', {
    has: heading(page, "Post-quantum signatures"),
  });
  await expect(section).toContainText(
    "4 smart accounts already signed with ML-DSA, designed to resist quantum computers.",
  );
  // each account once, with its newest signature
  const latest = section.locator("tbody").getByRole("row");
  await expect(latest).toHaveCount(3);
  await expect(latest.nth(0)).toContainText(/ML-DSA-87.*Safe wallet.*transfer/);
  await expect(latest.nth(1)).toContainText(/ML-DSA-65.*rotate_key/);

  // below the chart and above the most used ones
  const titles = await page
    .getByRole("heading", { level: 2 })
    .allTextContents();
  const at = (title: string) =>
    titles.findIndex((text) => text.startsWith(title));
  expect(at("Calls per hour")).toBeLessThan(at("Post-quantum signatures"));
  expect(at("Post-quantum signatures")).toBeLessThan(at("Most used"));

  await section.getByRole("link", { name: "See all" }).click();
  await expect(page).toHaveURL("/contracts/post-quantum");
});

test("the page of contracts goes without it where nobody signed so", async ({
  page,
}) => {
  await page.route(POST_QUANTUM, (route) =>
    route.fulfill({ json: postQuantumOf([]) }),
  );
  await page.goto("/contracts");
  await expect(heading(page, "Most used")).toBeVisible();
  await expect(heading(page, "Post-quantum signatures")).toHaveCount(0);
});

test("lists accounts, signatures and contracts", async ({ page }) => {
  await page.goto("/contracts/post-quantum");
  await expect(page).toHaveTitle(
    "Post-quantum signatures on Stellar - Soroscan",
  );
  await expect(heading(page, "4 smart accounts")).toBeVisible();
  await expect(rows(page).nth(0)).toContainText(
    /Safe wallet.*ML-DSA-44.*ML-DSA-87.*2.*1d ago/,
  );

  await page.getByRole("tab", { name: "Signatures" }).click();
  await expect(heading(page, "5 signatures")).toBeVisible();
  await expect(rows(page).nth(3)).toContainText("ML-DSA-65");

  await page.getByRole("tab", { name: "Contracts" }).click();
  await expect(heading(page, "3 contracts")).toBeVisible();
  await expect(rows(page).nth(0)).toContainText(/ML-DSA-65.*ML-DSA-87/);
  expect(await sideways(page)).toEqual([]);
});

test("a signature leads to its transaction and to who signed", async ({
  page,
}) => {
  await page.goto("/contracts/post-quantum?tab=signatures");
  const first = rows(page).nth(0);
  await expect(
    first.getByRole("link", { name: "Safe wallet" }),
  ).toHaveAttribute("href", `/contract/${contractOf(WALLET)}`);
  await first.getByRole("link", { name: hashOf(1) }).click();
  await expect(page).toHaveURL(`/tx/${hashOf(1)}`);
});

test("search and kinds narrow each list, and stay in the address", async ({
  page,
}) => {
  await page.goto("/contracts/post-quantum");
  await page.getByRole("searchbox").fill("safe");
  await expect(heading(page, "1 smart account")).toBeVisible();
  await expect(page).toHaveURL("/contracts/post-quantum?q=safe");

  await page.getByRole("tab", { name: "Signatures" }).click();
  await expect(heading(page, "2 signatures")).toBeVisible();
  await page.getByRole("button", { name: /Show only/ }).click();
  await page.getByRole("menuitemcheckbox", { name: /ML-DSA-44/ }).click();
  await page.keyboard.press("Escape");
  await expect(heading(page, "1 signature")).toBeVisible();
  await page.reload();
  await expect(heading(page, "1 signature")).toBeVisible();

  await page.getByRole("searchbox").fill("nothing like it");
  await expect(heading(page, "No signature fits")).toBeVisible();
  await page.getByRole("button", { name: "Show all of them" }).click();
  await expect(heading(page, "5 signatures")).toBeVisible();
});

test("says so when only the newest ones are listed", async ({ page }) => {
  await page.route(POST_QUANTUM, (route) =>
    route.fulfill({
      json: { ...USE, totals: { ...USE.totals, signatures: 1200 } },
    }),
  );
  await page.goto("/contracts/post-quantum?tab=signatures");
  await expect(
    heading(page, "5 signatures, out of the newest 5 of 1,200"),
  ).toBeVisible();
});

test("a failure is told, and can be tried again", async ({ page }) => {
  let isBroken = true;
  await page.route(POST_QUANTUM, (route) =>
    isBroken
      ? route.fulfill({ status: 503, json: { error: "nothing indexed yet" } })
      : route.fulfill({ json: USE }),
  );
  await page.goto("/contracts/post-quantum");
  await expect(
    page.getByRole("heading", {
      name: "Could not load the post-quantum signatures",
    }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  isBroken = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(heading(page, "4 smart accounts")).toBeVisible();
});

test("other networks say where the lists are", async ({ page }) => {
  await page.goto("/contracts/post-quantum?network=testnet");
  await expect(
    page.getByRole("heading", { name: "They are listed on Mainnet only" }),
  ).toBeVisible();
});
