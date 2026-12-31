import { expect, test, type Page } from "@playwright/test";
import {
  blockLiveHosts,
  expectNoLookup,
  fulfillPrices,
  HORIZON_PROVIDERS,
  INDEXER,
  labelWith,
  LOGO,
  RPC_PROVIDERS,
  sideways,
  wait,
} from "./hermetic";

const ISSUER = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
const CONTRACT = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const LONELY = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";

function assetStat() {
  return {
    _embedded: {
      records: [
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: ISSUER,
          contract_id: CONTRACT,
          num_claimable_balances: 955,
          num_liquidity_pools: 880,
          num_contracts: 54481,
          accounts: { authorized: 2368269 },
          balances: { authorized: "286497628.6977064" },
          claimable_balances_amount: "22457.8020574",
          liquidity_pools_amount: "2513708.2307253",
          contracts_amount: "37903151.4987654",
          flags: { auth_required: false, auth_revocable: true },
        },
      ],
    },
  };
}

function meta() {
  return {
    name: "USD Coin",
    description: "A fully collateralized US dollar stablecoin.",
    domain: "centre.io",
    icon: true,
  };
}

const PRICES = {
  "XLM/USDC": [...Array(40).fill(0.1), 0.11],
  "USDC/USDC": [...Array(40).fill(0.99), 0.98],
};

/** Trades of a hundred that somebody bought and somebody else sold. */
const TRADES = [true, false].map((isPurchase, index) => ({
  id: `284321251537764353-${index}`,
  ledger_close_time: "2026-08-30T12:00:00Z",
  base_account: LONELY,
  base_amount: "100.0000000",
  counter_account: ISSUER,
  counter_amount: "99.0000000",
  base_is_seller: isPurchase,
}));

/** What Horizon would pay for an amount, in USDC, one for one. */
const sale = (amount: string | null) => ({
  _embedded: {
    records: [{ source_amount: amount, destination_amount: amount, path: [] }],
  },
});

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const url = route.request().url();
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/trade_aggregations") {
        return fulfillPrices(route, PRICES);
      }
      if (pathname === "/trades") {
        return route.fulfill({ json: { _embedded: { records: TRADES } } });
      }
      if (pathname === "/paths/strict-send") {
        return route.fulfill({ json: sale(searchParams.get("source_amount")) });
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
            balances: [
              { asset_type: "native", balance: "55443902087.3472865" },
            ],
          },
        });
      }
      if (url.includes("/assets?") && url.includes(ISSUER)) {
        return route.fulfill({ json: assetStat() });
      }
      if (url.includes("/assets?")) {
        return route.fulfill({ json: { _embedded: { records: [] } } });
      }
      if (url.includes("/ledgers?")) {
        return route.fulfill({
          json: {
            _embedded: {
              records: [
                {
                  sequence: 64000123,
                  hash: "ab".repeat(32),
                  closed_at: "2026-08-30T12:00:00Z",
                  successful_transaction_count: 100,
                  failed_transaction_count: 1,
                  operation_count: 500,
                  protocol_version: 23,
                  paging_token: "1",
                  total_coins: "105443902087.3472865",
                },
              ],
            },
          },
        });
      }
      return route.fulfill({ status: 404, json: { status: 404 } });
    });
  }
  await page.route(INDEXER, (route) => {
    if (route.request().url().endsWith(`/assets/USDC/${ISSUER}/meta`)) {
      return route.fulfill({ json: meta() });
    }
    return route.fulfill({ status: 404, json: { error: "no meta" } });
  });
});

const panel = (page: Page, title: string) =>
  page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name: title }),
  });

/** A number at the top of the page, with what stands below it. */
const stat = (page: Page, name: string) =>
  page
    .getByRole("term")
    .filter({ hasText: new RegExp(`^${name}$`) })
    .locator("..");

test("a name that only repeats the code is not said twice", async ({
  page,
}) => {
  await page.route(
    INDEXER.replace("**", `assets/USDC/${ISSUER}/meta`),
    (route) => route.fulfill({ json: { ...meta(), name: "Usdc" } }),
  );

  await page.goto(`/asset/USDC-${ISSUER}`);

  await expect(page.getByRole("link", { name: "centre.io" })).toBeVisible();
  await expect(page.getByText("Usdc", { exact: true })).toHaveCount(0);
});

test("an issued asset shows its identity and ledger standing", async ({
  page,
}) => {
  await page.goto(`/asset/USDC-${ISSUER}`);

  await expect(
    page.getByRole("heading", { level: 1, name: "USDC" }),
  ).toBeVisible();
  await expect(page.getByText("USD Coin")).toBeVisible();
  await expect(page.getByRole("link", { name: "centre.io" })).toHaveAttribute(
    "href",
    "https://centre.io",
  );
  await expect(page.getByText("A fully collateralized")).toBeVisible();
  await expect(stat(page, "Holders")).toContainText("2,368,269");
  await expect(stat(page, "Supply")).toContainText("326.9 million");
  await expect(stat(page, "Supply")).toContainText("326,936,946.22925");

  const places = panel(page, "Where it is").getByRole("listitem");
  await expect(places.first()).toHaveText(
    /^In accounts 2,368,269 accounts286,497,628\.6977\d* 88%$/,
  );
  await expect(places.filter({ hasText: "880 pools" })).toBeVisible();

  const about = panel(page, "About this token");
  await expect(about.getByRole("link", { name: CONTRACT })).toHaveAttribute(
    "href",
    `/contract/${CONTRACT}`,
  );
  await expect(about).toContainText("It can freeze");
});

test("a token has its price, how it moved, and what was traded", async ({
  page,
}) => {
  await page.goto(`/asset/USDC-${ISSUER}`);

  await expect(stat(page, "Price")).toContainText("0.98 USDC");
  await expect(stat(page, "Price")).toContainText("-1.01% in 24 hours");
  // 40 hours at 0.99 and one at 0.98
  await expect(stat(page, "Traded in 7 days")).toContainText("40,580 USDC");

  const price = panel(page, "Price");
  await expect(price).toContainText("Highest 0.99");
  await expect(price).toContainText("Lowest 0.98");
  const line = price.getByRole("slider", {
    name: "Price over the last 7 days",
  });
  await line.hover();
  await expect(line).toContainText("0.99 USDC");

  const trades = panel(page, "Latest trades").getByRole("row");
  await expect(trades.nth(1)).toContainText(/GAEQ.*bought\s*100/);
  await expect(trades.nth(2)).toContainText(/GADQ.*sold\s*100.*for\s*99/);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("the line keeps the price of the hour that was tapped", async ({
    page,
  }) => {
    await page.goto(`/asset/USDC-${ISSUER}`);
    const line = page.getByRole("slider");
    const newest = await line.getAttribute("aria-valuetext");
    await line.tap({ position: { x: 2, y: 20 } });
    // the finger covers it, so it has to stay once that is lifted
    await page.waitForTimeout(400);
    await expect(line).toHaveAttribute("aria-valuenow", "0");
    await expect(line).not.toHaveAttribute("aria-valuetext", newest!);

    await page.getByRole("button", { name: "What is this?" }).first().tap();
    await expect(line).toHaveAttribute("aria-valuetext", newest!);
  });
});

test("a period picked later is asked for in the time of the servers", async ({
  page,
}) => {
  await page.goto(`/asset/USDC-${ISSUER}`);
  const price = panel(page, "Price");
  await expect(price.getByRole("slider")).toBeVisible();

  // by now their clock is known, and it is off from the one of the browser
  for (const [period, words] of [
    ["24h", "24 hours"],
    ["30d", "30 days"],
    ["1y", "year"],
  ]) {
    await price.getByRole("button", { name: period }).click();
    await expect(
      price.getByRole("slider", { name: `Price over the last ${words}` }),
    ).toBeVisible();
  }
});

test("a price that cannot be read is told apart from one that is not there", async ({
  page,
}) => {
  let isDown = true;
  const [isBack, comeBack] = wait();
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, async (route) => {
      if (!route.request().url().includes("/trade_aggregations")) {
        return route.fallback();
      }
      if (isDown) {
        return route.abort();
      }
      await isBack;
      return route.fallback();
    });
  }
  await page.goto(`/asset/USDC-${ISSUER}`);
  const price = panel(page, "Price");
  await expect(price).toContainText("Could not load the price.");
  await expect(stat(page, "Price")).toContainText("could not be loaded");

  isDown = false;
  // a part of the page that came late may be asking again already
  await price.getByRole("button", { name: /^Try/ }).click();
  await expect(
    price.getByRole("button", { name: "Trying again" }),
  ).toBeVisible();
  comeBack();
  await expect(price.getByRole("slider")).toBeVisible();
});

test("a word without an end does not widen the page", async ({ page }) => {
  await page.route(INDEXER, (route) =>
    route.request().url().endsWith("/meta")
      ? route.fulfill({
          json: {
            name: "W".repeat(80),
            description: "W".repeat(500),
            domain: `${"w".repeat(60)}.com`,
            icon: false,
          },
        })
      : route.fallback(),
  );
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/asset/USDC-${ISSUER}`);
  await expect(page.getByText("W".repeat(400))).toBeVisible();
  expect(await sideways(page)).toEqual([]);
});

test("the trades fit a phone while they load, and their columns stay", async ({
  page,
}) => {
  const [isAnswered, answer] = wait();
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, async (route) => {
      if (new URL(route.request().url()).pathname === "/trades") {
        await isAnswered;
      }
      await route.fallback();
    });
  }
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/asset/USDC-${ISSUER}`);
  const trades = panel(page, "Latest trades");
  const age = trades.getByRole("columnheader").last();
  await expect(age).toBeVisible();
  expect(await sideways(page)).toEqual([]);
  const before = await age.boundingBox();

  answer();
  await expect(trades.getByText("bought").first()).toBeVisible();
  expect(await sideways(page)).toEqual([]);
  const after = await age.boundingBox();
  expect(Math.abs(after!.x - before!.x)).toBeLessThan(16);
});

test("trades that cannot be read are not waited for", async ({ page }) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      new URL(route.request().url()).pathname === "/trades"
        ? route.abort()
        : route.fallback(),
    );
  }
  await page.goto(`/asset/USDC-${ISSUER}`);
  await expect(panel(page, "Latest trades")).toContainText(
    "Could not load the latest trades.",
  );
});

test("the check says in words what speaks against a token", async ({
  page,
}) => {
  await labelWith(page, {});
  await page.goto(`/asset/USDC-${ISSUER}`);
  const check = panel(page, "Token check");
  // its issuer has no account anymore
  await expect(check).toContainText("nobody answers for this token");
  await expect(check).toContainText("If you buy for 100 USDC and sell at once");
  await expect(check).toContainText("You get back100 USDC");
  const rest = check.getByText("Nobody has reported the issuer so far.");
  await expect(rest).toBeHidden();
  await check.getByRole("group").click();
  await expect(rest).toBeVisible();
});

// what the network holds for the contract of BLND: the right to make more
// belongs to another contract, and nobody can sign for the issuer anymore
const BLND = "GDJEHTBE6ZHUXSWFI642DCGLUOECLHPF3KSXHPXTSTJ7E3JF6MQ5EZYY";
const BLND_CONTRACT =
  "AAAABgAAAAAAAAAB9dY2s8jXzG7hE8SbmuCde2oc7rMwUvMBIanSieZmJ1MAAAAUAAAAAQAAABMAAAABAAAAAQAAAAMAAAAPAAAACE1FVEFEQVRBAAAAEQAAAAEAAAADAAAADwAAAAdkZWNpbWFsAAAAAAMAAAAHAAAADwAAAARuYW1lAAAADgAAAD1CTE5EOkdESkVIVEJFNlpIVVhTV0ZJNjQyRENHTFVPRUNMSFBGM0tTWEhQWFRTVEo3RTNKRjZNUTVFWllZAAAAAAAADwAAAAZzeW1ib2wAAAAAAA4AAAAEQkxORAAAABAAAAABAAAAAQAAAA8AAAAFQWRtaW4AAAAAAAASAAAAAZ0Gel9AkUsDWuu6+SbUCRlzFlK2nwK7xX8HAimS6MEoAAAAEAAAAAEAAAABAAAADwAAAAlBc3NldEluZm8AAAAAAAAQAAAAAQAAAAIAAAAPAAAACUFscGhhTnVtNAAAAAAAABEAAAABAAAAAgAAAA8AAAAKYXNzZXRfY29kZQAAAAAADgAAAARCTE5EAAAADwAAAAZpc3N1ZXIAAAAAAA0AAAAg0kPMJPZPS8rFR7mhiMujiCWd5dqlc77zlNPybSXzIdI=";

test("a locked issuer does not hide who can still make more", async ({
  page,
}) => {
  await labelWith(page, {});
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const url = route.request().url();
      if (url.includes("/assets?")) {
        const [stat] = assetStat()._embedded.records;
        const blnd = { ...stat, asset_code: "BLND", asset_issuer: BLND };
        return route.fulfill({ json: { _embedded: { records: [blnd] } } });
      }
      return url.endsWith(`/accounts/${BLND}`)
        ? route.fulfill({
            json: {
              account_id: BLND,
              sequence: "284301468918349824",
              subentry_count: 0,
              flags: {},
              signers: [{ key: BLND, weight: 0, type: "ed25519_public_key" }],
              thresholds: {
                low_threshold: 88,
                med_threshold: 88,
                high_threshold: 88,
              },
              balances: [],
            },
          })
        : route.fallback();
    });
  }
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { id } = route.request().postDataJSON() as { id: number };
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            entries: [{ xdr: BLND_CONTRACT, lastModifiedLedgerSeq: 65707997 }],
            latestLedger: 66202370,
          },
        },
      });
    });
  }
  await page.goto(`/asset/BLND-${BLND}`);
  const supply = panel(page, "Token check")
    .getByRole("listitem")
    .filter({ hasText: "Supply" });
  await expect(supply).toContainText("one contract can still make more");
  await expect(supply.getByRole("link")).toHaveText("CCOQ...RGRR");
});

const BANK = {
  address: ISSUER,
  name: "Big Bank",
  kind: "issuer",
  source: "https://bank.example/.well-known/stellar.toml",
};

test("nobody trades the share of a fund here, which is no trap", async ({
  page,
}) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/paths/strict-send")
        ? route.fulfill({ json: { _embedded: { records: [] } } })
        : route.fallback(),
    );
  }
  const openAs = async (kind: string) => {
    await labelWith(page, {
      names: [{ ...BANK, project: "big-bank" }],
      projects: [
        {
          id: "big-bank",
          name: "Big Bank Funds",
          kind,
          about: "Shares of a fund that lends to governments.",
        },
      ],
    });
    await page.goto(`/asset/USDC-${ISSUER}`);
  };
  const check = panel(page, "Token check");
  const trap = check.getByText("Cannot be sold");

  await openAs("rwa");
  await expect(
    page.getByRole("link", { name: "Big Bank Funds" }),
  ).toHaveAttribute("href", "/project/big-bank");
  await check.getByRole("group").click();
  await expect(check.getByText("Not traded here")).toBeVisible();
  await expect(
    check.getByText(
      "Tokens like this are bought from the issuer and given back to it.",
    ),
  ).toBeVisible();
  await expect(trap).toBeHidden();

  await openAs("stablecoin");
  await expect(trap).toBeVisible();
});

test("an issued asset says who issues it", async ({ page }) => {
  await labelWith(page, { names: [BANK] });
  await page.goto(`/asset/USDC-${ISSUER}`);

  await expect(page.getByText("Big Bank", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Proof" })).toHaveAttribute(
    "href",
    BANK.source,
  );
  // whole, but short where that does not fit on one line
  const issuer = page.getByText("Issued by").getByRole("link");
  await expect(issuer).toHaveText(ISSUER);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(issuer).toHaveText(
    `${ISSUER.slice(0, 4)}...${ISSUER.slice(-4)}`,
  );
});

test("the words of the issuer stand under its name, and not as a fact", async ({
  page,
}) => {
  await page.goto(`/asset/USDC-${ISSUER}`);
  await expect(panel(page, "About this token")).toContainText(
    /Its issuer says\s*A fully collateralized/,
  );
});

test("a token without a logo of its own wears that of its project", async ({
  page,
}) => {
  const source = "https://github.com/soroscan-io/directory";
  const project = "example";
  await labelWith(page, {
    names: [
      { address: ISSUER, name: "Example", kind: "defi", source, project },
    ],
    projects: [
      {
        id: project,
        name: "Example",
        kind: "defi",
        about: "People lend and borrow tokens here.",
        logo: LOGO,
        tokens: [`USDC-${ISSUER}`],
      },
    ],
  });
  await page.route(`**/assets/USDC/${ISSUER}/icon`, (route) =>
    route.fulfill({ status: 404, json: { error: "no icon for this asset" } }),
  );
  await page.goto(`/asset/USDC-${ISSUER}`);
  const heading = page.getByRole("heading", { level: 1, name: /USDC/ });
  await expect(heading).toBeVisible();
  const pictures = page.locator(`img[src="${LOGO}"]`);
  await expect(pictures.first()).toHaveCSS("opacity", "1");
  await expect(page.locator('img[src$="/icon"]')).toHaveCount(0);
});

test("an asset of a reported issuer warns, and shows no price", async ({
  page,
}) => {
  await labelWith(page, {
    reports: [
      {
        address: ISSUER,
        note: "Sells a dollar that nobody pays back.",
        source: "https://github.com/soroscan-io/directory/issues/7",
      },
    ],
  });
  await page.goto(`/asset/USDC-${ISSUER}`);

  await expect(
    page.getByText("Sells a dollar that nobody pays back.").first(),
  ).toBeVisible();
  await expect(stat(page, "Price")).toContainText(
    "Not shownbecause its issuer was reported",
  );
  await expect(panel(page, "Token check")).toContainText(
    "The issuer is on the public list of reported addresses",
  );
  await expect(page.getByRole("slider")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Latest trades" }),
  ).toHaveCount(0);
});

/** Lets the ledger know the issuer of the token, with these things about it. */
async function answerIssuer(page: Page, facts: { home_domain?: string } = {}) {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().endsWith(`/accounts/${ISSUER}`)
        ? route.fulfill({
            json: {
              account_id: ISSUER,
              sequence: "1",
              subentry_count: 0,
              flags: {},
              signers: [{ key: ISSUER, weight: 1, type: "ed25519_public_key" }],
              thresholds: {
                low_threshold: 0,
                med_threshold: 0,
                high_threshold: 0,
              },
              balances: [],
              ...facts,
            },
          })
        : route.fallback(),
    );
  }
}

test("a token whose issuer is not to be used any more says so", async ({
  page,
}) => {
  await labelWith(page, {
    names: [
      {
        address: ISSUER,
        name: "Old Dollar",
        kind: "issuer",
        source: "https://dollar.example/warning",
        tags: ["do-not-use"],
      },
    ],
  });
  await answerIssuer(page);
  await page.goto(`/asset/USDC-${ISSUER}`);
  await expect(
    page.getByText("Do not use this token. Its own project warns about it."),
  ).toBeVisible();
  await expect(panel(page, "Token check")).toContainText(
    "Old Dollar is the issuer, and its own project says not to use it.",
  );
  await expect(page.getByText(/was reported/)).toHaveCount(0);
});

const BAD_WEBSITE = {
  domain: "centre.io",
  note: "Asks its visitors for their recovery phrase.",
  source: "https://github.com/soroscan-io/directory/issues/8",
};

/** What a token page looks like when its website was reported. */
async function expectWebsiteWarning(page: Page) {
  await expect(
    page.getByText(
      "The website of this token, centre.io, was reported: Asks its visitors for their recovery phrase.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Read the report" }),
  ).toHaveAttribute("href", BAD_WEBSITE.source);
  await expect(page.locator('a[href*="centre.io"]')).toHaveCount(0);
  await expect(stat(page, "Price")).toContainText(
    "Not shownbecause its website was reported",
  );
  const check = panel(page, "Token check");
  await expect(check).toContainText("There are danger signs");
  await expect(check).toContainText(
    "Its website, centre.io, is on the public list of reported websites",
  );
  await expect(page.getByRole("slider")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Latest trades" }),
  ).toHaveCount(0);
}

test("an asset of a reported website warns, and no link leads there", async ({
  page,
}) => {
  await labelWith(page, { domains: [BAD_WEBSITE] });
  await page.goto(`/asset/USDC-${ISSUER}`);

  await expectWebsiteWarning(page);
  await expect(page.getByText("USD Coin").locator("..")).toContainText(
    "Reported website: centre.io",
  );
});

test("a website that does not list the asset warns when its issuer names it", async ({
  page,
}) => {
  await labelWith(page, { domains: [BAD_WEBSITE] });
  await page.route(INDEXER, (route) =>
    route.fulfill({ status: 404, json: { error: "no meta" } }),
  );
  await answerIssuer(page, { home_domain: "wallet.centre.io" });
  await page.goto(`/asset/USDC-${ISSUER}`);

  await expectWebsiteWarning(page);
});

test("a list of assets has room for a website on a phone only to warn", async ({
  page,
}) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      return pathname === "/assets" && !searchParams.has("cursor")
        ? route.fulfill({ json: assetStat() })
        : route.fallback();
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/asset/USDC");
  const website = page.getByRole("row").getByText("centre.io");
  await expect(website).toBeAttached();
  await expect(website).toBeHidden();

  await labelWith(page, { domains: [BAD_WEBSITE] });
  await page.reload();
  await expect(website).toBeVisible();
  await expect(page.getByRole("row").last()).toContainText(
    "Reported website: centre.io",
  );
});

test("an asset nobody holds says so instead of showing numbers", async ({
  page,
}) => {
  await page.goto(`/asset/NOPE-${LONELY}`);

  await expect(
    page.getByRole("heading", { name: "No account holds this token" }),
  ).toBeVisible();
  await expect(page.getByRole("term")).toHaveCount(0);
  await page.getByRole("link", { name: "Show all tokens named NOPE" }).click();
  await expect(page).toHaveURL("/asset/NOPE");
});

test("the native asset page knows itself without any issuer", async ({
  page,
}) => {
  await page.goto("/asset/XLM");

  await expect(page.getByText("Stellar Lumens")).toBeVisible();
  // where every other token names its issuer
  await expect(page.getByText("Every fee is paid in it.")).toBeVisible();
  await expect(stat(page, "Price")).toContainText("0.11 USDC");
  await expect(stat(page, "Price")).toContainText("+10% in 24 hours");
  // without the 55 billion that were destroyed
  await expect(stat(page, "Supply")).toContainText("50 billion");
  await expect(stat(page, "Supply")).toContainText("50,000,000,000 XLM");
  await expect(
    page.getByRole("main").getByRole("link", { name: "stellar.org" }),
  ).toHaveAttribute("href", "https://stellar.org");
});

test("on a test network a token has no price", async ({ page }) => {
  await page.route("https://horizon-testnet.stellar.org/**", (route) =>
    route.fulfill({ json: assetStat() }),
  );
  await page.goto(`/asset/USDC-${ISSUER}?network=testnet`);
  await expect(stat(page, "Holders")).toContainText("2,368,269");
  await expect(panel(page, "Where it is")).toBeVisible();
  for (const missing of ["Price", "Token check", "Latest trades"]) {
    await expect(page.getByRole("heading", { name: missing })).toHaveCount(0);
  }
});

test("a malformed asset reference is called out, not looked up", async ({
  page,
}) => {
  await expectNoLookup(page, "/asset/not-an-asset", "not-an-asset");

  await expect(
    page.getByRole("heading", { level: 1, name: "Not a valid token" }),
  ).toBeVisible();
});
