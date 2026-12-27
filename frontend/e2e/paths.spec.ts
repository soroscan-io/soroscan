import { expect, test, type Page } from "@playwright/test";
import {
  blockLiveHosts,
  expectNoLookup,
  HORIZON_PROVIDERS,
  labelWith,
} from "./hermetic";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const C = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const HASH = "a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4";
const SECRET = "SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X";
const PHRASE = `${"abandon ".repeat(11)}about`;

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
});

test("a direct transaction URL renders the shell", async ({ page }) => {
  await page.goto(`/tx/${HASH}`);

  await expect(
    page.getByRole("heading", { name: "Transaction", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(HASH)).toBeVisible();
});

const LEADS_ON = [
  // the right thing on the wrong page
  [`/account/${C}`, `/contract/${C}`],
  [`/contract/${G}`, `/account/${G}`],
  [`/tx/${G}`, `/account/${G}`],
  ["/tx/64000123", "/ledger/64000123"],
  // the right thing without a page, or with the page of another site
  [`/${G}`, `/account/${G}`],
  ["/64000123", "/ledger/64000123"],
  [`/transactions/${HASH}`, `/tx/${HASH}`],
  [`/contracts/${C}`, `/contract/${C}`],
  [`/explorer/public/account/${G}`, `/account/${G}`],
  [`/explorer/testnet/contract/${C}`, `/contract/${C}?network=testnet`],
  // the right thing in another spelling
  [`/account/${G.toLowerCase()}`, `/account/${G}`],
  [`/tx/${HASH.toUpperCase()}`, `/tx/${HASH}`],
  ["/ledger/64,000,123", "/ledger/64000123"],
  ["/ledger/064000123", "/ledger/64000123"],
  ["/asset/native", "/asset/XLM"],
  [`/asset/USDC:${G}`, `/asset/USDC-${G}`],
];

for (const [path, target] of LEADS_ON) {
  test(`${path} leads to ${target}`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(target);
    // the wrong address does not stay behind in the history
    expect(await page.evaluate(() => window.history.length)).toBe(2);
  });
}

const LEADS_NOWHERE = [
  ["/account/not-an-address", "Not a valid account address"],
  ["/account/alice*example.org", "This is a name from example.org"],
  [`/account/${G.slice(0, -1)}`, "This address is too short"],
  [`/account/${G.slice(0, -1)}Q`, "This address has a typo"],
  [
    "/account/0x52908400098527886E0F7030069857D2E4169EE7",
    "This is an address of another blockchain",
  ],
  ["/account/%E2%80%AEabc%3Cscript%3E", "Not a valid account address"],
  ["/tx/zzzz", "Not a valid transaction hash"],
  ["/ledger/0x1", "Not a valid ledger number"],
  ["/ledger/99999999999", "No ledger has such a high number"],
  ["/asset/not-an-asset", "Not a valid token"],
  ["/about", "Page not found"],
];

for (const [path, reason] of LEADS_NOWHERE) {
  test(`${path} says: ${reason}`, async ({ page }) => {
    const text = decodeURIComponent(path).split("/").at(-1)!;
    await expectNoLookup(page, path, text);

    await expect(
      page.getByRole("heading", { level: 1, name: reason }),
    ).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
    // the next try starts from what is there
    await expect(page.getByRole("combobox", { name: "Search" })).toBeVisible();
  });
}

for (const [path, title] of [
  ["/bad.example", "Page not found"],
  ["/https://www.bad.example/claim", "Page not found"],
  ["/alice*bad.example", "Page not found"],
  ["/account/bad.example", "Not a valid account address"],
  ["/account/alice*bad.example", "Not a valid account address"],
]) {
  test(`${path} says that this website was reported`, async ({ page }) => {
    await labelWith(page, {
      domains: [
        {
          domain: "bad.example",
          note: "Asks its visitors for their recovery phrase.",
          source: "https://github.com/soroscan-io/address-labels/issues/7",
        },
      ],
    });
    await expectNoLookup(page, path, "bad.example");

    await expect(
      page.getByRole("heading", { level: 1, name: title }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "The website bad.example was reported: Asks its visitors for their recovery phrase.",
      ),
    ).toBeVisible();
  });
}

for (const [secret, kind, address] of [
  [SECRET, "secret key", "/secret-key"],
  [PHRASE, "recovery phrase", "/recovery-phrase"],
]) {
  for (const place of ["/account/", "/tx/", "/", "/?q=", "/ledger/5#"]) {
    test(`a ${kind} after ${place} leaves the address bar`, async ({
      page,
    }) => {
      await page.goto("/");
      await expectNoLookup(page, place + encodeURIComponent(secret), secret);

      await expect(page).toHaveURL(address);
      await expect(
        page.getByRole("heading", { name: `That was a ${kind}` }),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText(secret);
      await expect(page).not.toHaveTitle(new RegExp(secret.slice(0, 20)));
      await expect(page.getByRole("combobox", { name: "Search" })).toHaveValue(
        "",
      );
      await page.goBack();
      await expect(page).toHaveURL("/");
    });
  }
}

const account = {
  account_id: G,
  sequence: "1",
  subentry_count: 0,
  signers: [],
  thresholds: {},
  balances: [],
};

/** Mainnet answers and knows nothing; testnet knows what `isThere` says. */
async function onlyOnTestnet(page: Page, isThere: boolean) {
  for (const pattern of [
    ...HORIZON_PROVIDERS,
    "https://horizon-testnet.stellar.org/**",
    "https://horizon-futurenet.stellar.org/**",
  ]) {
    await page.route(pattern, (route) =>
      isThere && route.request().url().includes("testnet")
        ? route.fulfill({ json: account })
        : route.fulfill({ status: 404, json: { status: 404 } }),
    );
  }
}

test("says when something is on another network, and leads there", async ({
  page,
}) => {
  await onlyOnTestnet(page, true);
  await page.goto(`/account/${G}`);

  await expect(
    page.getByRole("heading", { name: "It is on Testnet" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open it on Testnet" }).click();
  await expect(page).toHaveURL(`/account/${G}?network=testnet`);
});

test("says when nothing is there on any network", async ({ page }) => {
  await onlyOnTestnet(page, false);
  await page.goto(`/account/${G}`);

  await expect(
    page.getByRole("heading", { name: "There is no account at this address" }),
  ).toBeVisible();
  await expect(
    page.getByText("It is not on Testnet or Futurenet either."),
  ).toBeVisible();
});

test("lists every token with a name, the most held one first", async ({
  page,
}) => {
  const token = (code: string, asset_issuer: string, authorized: number) => ({
    asset_type: "credit_alphanum4",
    asset_code: code,
    asset_issuer,
    accounts: { authorized },
  });
  const other = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname !== "/assets") {
        return route.abort();
      }
      // in the order of their issuers, from the cursor on
      const [, after = ""] = searchParams.get("cursor")?.split("_") ?? [];
      const records =
        searchParams.get("asset_code") === "ABC"
          ? [token("ABC", G, 3), token("ABC", other, 1200)].filter(
              ({ asset_issuer: issuer }) => issuer > after,
            )
          : [];
      return route.fulfill({ json: { _embedded: { records } } });
    });
  }
  await page.goto("/asset/ABC");
  await expect(
    page.getByRole("heading", { level: 1, name: "Tokens named ABC" }),
  ).toBeVisible();
  await expect(page.getByText("so 2 of them have this one")).toBeVisible();
  const rows = page.getByRole("row");
  await expect(rows.nth(1)).toContainText(/GAEQ\.\.\.SH7S.*1,200/);
  await expect(rows.nth(2)).toContainText(/GADQ\.\.\.OZPI.*3/);

  // small letters make another name, and nearly always the wrong one
  await page.goto("/asset/abc");
  await expect(
    page.getByRole("heading", { name: "No token on Mainnet is named abc" }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "Show the tokens named ABC instead" })
    .click();
  await expect(page).toHaveURL("/asset/ABC");
});
