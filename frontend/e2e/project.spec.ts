import { expect, test, type Page } from "@playwright/test";
import {
  accountOf,
  blockLiveHosts,
  contractOf,
  countCalls,
  COUNTS,
  countsOf,
  HORIZON_PROVIDERS,
  INDEXER,
  keepInLedger,
  LABELS,
  labelWith,
  places,
  sideways,
  wait,
  type CalledContract,
  type Period,
} from "./hermetic";

const [ROUTER, LENDER] = [1, 2].map(contractOf);
const POOLS = Array.from({ length: 11 }, (_, index) => contractOf(20 + index));
const [ISSUER, TREASURY, DESK, POCKET, BANK] = [1, 2, 3, 4, 5].map(accountOf);

const SOURCE = "https://github.com/soroscan-io/directory";
const known = (
  address: string,
  name: string,
  project: string,
  kind = "service",
) => ({ address, name, kind, source: SOURCE, project });

const SWAP = {
  id: "swap",
  name: "Swap",
  kind: "defi",
  about:
    "People swap one token for another here, and pay a small part of it for that.",
  website: "https://www.swap.example",
  docs: "https://swap.example/docs/",
  source_code: "https://github.com/swap-example",
  tokens: [`SWAP-${ISSUER}`, `vSWAP-${ISSUER}`],
};
const LIST = {
  names: [
    known(TREASURY, "Swap treasury", "swap"),
    known(ISSUER, "Swap", "swap", "issuer"),
    known(DESK, "Swap desk", "swap", "exchange"),
    ...POOLS.map((pool, index) =>
      known(pool, `Swap pool ${String.fromCharCode(65 + index)}`, "swap"),
    ),
    known(ROUTER, "Swap router", "swap"),
    known(LENDER, "Lender", "lender"),
    known(POCKET, "Pocket", "pocket", "wallet"),
    known(BANK, "Big Bank", "big-bank", "issuer"),
  ],
  projects: [
    {
      id: "big-bank",
      name: "Big Bank",
      kind: "rwa",
      about: "Shares of a fund that holds bonds.",
      website: "https://bank.example",
      tokens: Array.from(
        { length: 23 },
        (_, index) => `FUND${String.fromCharCode(65 + index)}-${BANK}`,
      ),
    },
    {
      id: "lender",
      name: "Lender",
      kind: "defi",
      about: "People lend and borrow tokens here.",
    },
    {
      id: "pocket",
      name: "Pocket",
      kind: "wallet",
      about: "A wallet to hold and send tokens.",
    },
    SWAP,
  ],
};

const LONG_AGO = "2024-07-01T12:00:00Z";
const CALLED: CalledContract[] = [
  {
    contract: ROUTER,
    name: "swap_chained",
    calls: 9000,
    before: 6000,
    firstCalledAt: LONG_AGO,
  },
  {
    contract: POOLS[10],
    name: "deposit",
    calls: 900,
    before: 0,
    firstCalledAt: "2026-12-24T07:00:00Z",
  },
  {
    contract: POOLS[4],
    name: "withdraw",
    calls: 100,
    before: 200,
    firstCalledAt: "2025-02-03T07:00:00Z",
  },
];

const ordinary = (contracts: string[], period: Period) =>
  countsOf(contracts, CALLED, period);

/** How many hold a token, and how many of it there are. */
const HELD: Record<string, [number, string]> = {
  SWAP: [12_345, "1000000000.0000000"],
  vSWAP: [1, "250.5000000"],
  WWWWWWWWWWWW: [2_368_269, "922337203685.4775807"],
};

/** Lets Horizon answer about tokens, and keeps which it was asked for. */
async function holdTokens(page: Page): Promise<string[]> {
  const asked: string[] = [];
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname !== "/assets") {
        return route.abort();
      }
      const code = searchParams.get("asset_code")!;
      asked.push(code);
      const [authorized, supply] = HELD[code] ?? [];
      const records =
        authorized === undefined
          ? []
          : [
              {
                asset_type: "credit_alphanum12",
                asset_code: code,
                asset_issuer: searchParams.get("asset_issuer"),
                accounts: { authorized },
                balances: { authorized: supply },
                flags: {},
              },
            ];
      return route.fulfill({ json: { _embedded: { records } } });
    });
  }
  return asked;
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await page.clock.install({ time: new Date("2026-12-26T19:20:00Z") });
  await labelWith(page, LIST);
  await keepInLedger(page, []);
  await page.route(INDEXER, (route) => {
    const { pathname } = new URL(route.request().url());
    return pathname === `/assets/SWAP/${ISSUER}/meta`
      ? route.fulfill({ json: { name: "Swap Token", domain: "swap.example" } })
      : route.fulfill({ status: 404, json: { error: "no meta" } });
  });
});

const panel = (page: Page, title: string) =>
  page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name: title, exact: true }),
  });

/** A number at the top of the page, with what stands below it. */
const stat = (page: Page, name: string) =>
  page
    .getByRole("term")
    .filter({ hasText: new RegExp(`^${name}$`) })
    .locator("..");

const rows = (page: Page, title: string) =>
  panel(page, title).locator("tbody").getByRole("row");
const tiles = (page: Page) => page.locator("main ul > li");
const bars = (page: Page) => page.getByRole("slider");
const robots = (page: Page) => page.locator('meta[name="robots"]');

test("says who a project is, and shows everything that is its own", async ({
  page,
}) => {
  const asked = await countCalls(page, ordinary);
  await holdTokens(page);
  await page.goto("/project/swap");

  await expect(
    page.getByRole("heading", { level: 1, name: "Swap" }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Swap on Stellar - Soroscan");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    "People swap one token for another here, and pay a small part of it for that. Soroscan knows 12 of its contracts and 2 of its tokens on Stellar.",
  );
  await expect(robots(page)).toHaveCount(0);
  await expect(
    page.getByText(
      "People swap one token for another here, and pay a small part of it for that.",
    ),
  ).toBeVisible();

  await expect(stat(page, "Calls in 7 days")).toHaveText(
    "Calls in 7 days70,000+61%on the week before",
  );
  await expect(stat(page, "Contracts")).toHaveText(
    "Contracts123 called directly this week",
  );
  await expect(stat(page, "Tokens")).toHaveText("Tokens2SWAP, vSWAP");
  await expect(stat(page, "In use since")).toHaveText("In use sinceJul 2024");

  for (const [index, name] of [
    "Swap router swap_chained +50% 63,000",
    "Swap pool K deposit New 6,300",
    "Swap pool E withdraw -50% 700",
    "Swap pool A - - none directly",
    "Swap pool B - - none directly",
  ].entries()) {
    await expect(rows(page, "Contracts").nth(index)).toHaveAccessibleName(name);
  }
  await expect(rows(page, "Tokens")).toHaveText([
    /^SWAPSwap Token12,345.*1 billion$/,
    /^vSWAP1.*250\.5$/,
  ]);
  // the issuer stands with its tokens already
  await expect(rows(page, "Accounts")).toHaveText([
    /^Swap treasury.*Service$/,
    /^Swap desk.*Exchange$/,
  ]);
  // the week of all projects, for those that are shown beside it
  expect(asked.toSorted()).toEqual([
    ["month", [...POOLS, ROUTER]],
    ["week", [LENDER, ...POOLS, ROUTER]],
  ]);

  await expect(page.getByRole("heading")).toHaveText([
    "Swap",
    "Calls per day",
    "Contracts",
    "Tokens",
    "Accounts",
    "More in DeFi",
  ]);
  await rows(page, "Contracts").first().getByRole("link").click();
  await expect(page).toHaveURL(`/contract/${ROUTER}`);
});

test("a contract that its own project warns about is marked in the list", async ({
  page,
}) => {
  await labelWith(page, {
    ...LIST,
    names: LIST.names.map((name) =>
      name.address === POOLS[0]
        ? { ...name, tags: ["old", "do-not-use"] }
        : name,
    ),
  });
  await countCalls(page, ordinary);
  await holdTokens(page);
  await page.goto("/project/swap");

  // an old one that nobody calls goes last
  await page.getByRole("button", { name: "Show 2 more" }).click();
  const contracts = rows(page, "Contracts");
  await expect(contracts.last()).toHaveText(/Do not use.*Swap pool A/);
  await expect(contracts.filter({ hasText: "Do not use" })).toHaveCount(1);
});

test("each of its links stands there once, and tells nobody where one comes from", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/project/swap");
  for (const [name, href] of [
    ["swap.example", "https://www.swap.example"],
    ["Docs", "https://swap.example/docs/"],
    ["Source code", "https://github.com/swap-example"],
    [
      "Tell us",
      `${SOURCE}/issues/new?template=correction.yml&title=correction%3A+Swap&address=Swap`,
    ],
  ]) {
    const link = page.locator("main").getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noreferrer");
    await expect(page.locator(`main a[href="${href}"]`)).toHaveCount(1);
  }
});

test("a website of it that was reported is no link, and the page says why", async ({
  page,
}) => {
  await labelWith(page, {
    ...LIST,
    domains: [
      {
        domain: "swap.example",
        note: "Asks its visitors for their recovery phrase.",
        source: `${SOURCE}/issues/7`,
      },
    ],
  });
  await countCalls(page, ordinary);
  await page.goto("/project/swap");
  const main = page.locator("main");
  const why =
    "was reported: Asks its visitors for their recovery phrase. Read the report";
  await expect(main).toContainText(
    `The website of this project, swap.example, ${why}`,
  );
  await expect(main).toContainText(
    "Reported website: swap.exampleReported website: swap.example/docsSource code",
  );
  await expect(main.locator('a[href*="swap.example"]')).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Source code" })).toBeVisible();

  await page.goto("/project/pay.swap.example");
  await expect(
    page.getByRole("heading", { level: 1, name: "Unknown project" }),
  ).toBeVisible();
  await expect(main).toContainText(`The website swap.example ${why}`);
});

test("its kind leads to all that are of the same", async ({ page }) => {
  await countCalls(page, ordinary);
  for (const [path, kind, target, names] of [
    ["/project/swap", "DeFi", "?tab=defi", ["Swap", "Lender"]],
    // a group with several kinds is searched for the one
    ["/project/pocket", "Wallet", "?tab=payments&q=wallet", ["Pocket"]],
  ] as const) {
    await page.goto(path);
    await page
      .locator("main")
      .getByRole("link", { name: kind, exact: true })
      .click();
    await expect(page).toHaveURL(`/projects${target}`);
    await expect(tiles(page).getByRole("link")).toHaveText([...names]);
  }
});

test("its calls are drawn over the time that somebody picks", async ({
  page,
}) => {
  const [isCounted, count] = wait();
  const asked = await countCalls(page, async (contracts, period) => {
    if (period === "day") {
      await isCounted;
    }
    return ordinary(contracts, period);
  });
  await page.goto("/project/swap");
  const chart = (step: string) => panel(page, `Calls per ${step}`);
  const picker = page.getByRole("group", { name: "Period" });
  const pick = (period: string) => picker.getByRole("button", { name: period });
  await expect(picker.getByRole("button")).toHaveText([
    "24h",
    "7d",
    "30d",
    "1y",
  ]);
  await expect(bars(page)).toHaveAccessibleName(
    "Calls per day over the last 30 days",
  );
  await expect(chart("day")).toContainText(
    /Total 300,000Peak [\d,]+\+61% on the 30 days before/,
  );
  await expect(bars(page)).toHaveAttribute(
    "aria-valuetext",
    /^[\d,]+ calls, Fri, Dec 25$/,
  );
  await expect(pick("30d")).toHaveAttribute("aria-pressed", "true");

  // the old ones stay until the others are there
  await pick("24h").click();
  await expect(pick("24h")).toHaveAttribute("aria-pressed", "true");
  const waiting = page.locator("main [aria-busy=true]");
  await expect(waiting).toContainText("Total 300,000");
  await expect(waiting).toHaveCSS("opacity", "0.6");
  count();
  await expect(chart("hour")).toContainText(
    /Total 10,000Peak [\d,]+\+61% on the 24 hours before/,
  );
  await expect(waiting).toHaveCount(0);
  await expect(bars(page)).toHaveAccessibleName(
    "Calls per hour over the last 24 hours",
  );

  await pick("7d").click();
  await expect(chart("day")).toContainText("Total 70,000");
  await pick("1y").click();
  await expect(chart("week")).toContainText("Total 3,640,000");
  await expect(bars(page)).toHaveAccessibleName(
    "Calls per week over the last year",
  );
  // somebody who goes back to one has it at once
  await pick("30d").click();
  await expect(chart("day")).toContainText("Total 300,000");
  expect(asked.map(([period]) => period).toSorted()).toEqual([
    "day",
    "month",
    "week",
    "week",
    "year",
  ]);
});

test("a time without calls says so, and a new project has none before", async ({
  page,
}) => {
  await countCalls(page, (contracts, period) =>
    countsOf(contracts, period === "day" ? [] : [CALLED[1]], period),
  );
  await page.goto("/project/swap");
  await expect(panel(page, "Calls per day")).toContainText(
    /Total 27,000Peak [\d,]+none in the 30 days before/,
  );
  const pick = (period: string) => page.getByRole("button", { name: period });
  await pick("24h").press("Enter");
  await expect(panel(page, "Calls per hour")).toContainText(
    "Nobody called it directly in the last 24 hours. Other contracts may still use it.",
  );
  await expect(bars(page)).toHaveCount(0);
  // a keyboard goes on from where it was
  await expect(pick("24h")).toBeFocused();
  await pick("1y").press("Enter");
  await expect(panel(page, "Calls per week")).toContainText("Total 327,600");
  await expect(pick("1y")).toBeFocused();
});

test("a project is not said to be unused on its first day", async ({
  page,
}) => {
  const newcomer = {
    ...CALLED[0],
    calls: 0,
    before: 0,
    firstCalledAt: "2026-12-26T19:00:00Z",
  };
  await countCalls(page, (contracts, period) =>
    countsOf(contracts, [newcomer], period),
  );
  await page.goto("/project/swap");
  await expect(stat(page, "Calls in 7 days")).toContainText(
    "-its first day is not over yet",
  );
  await expect(panel(page, "Calls per day")).toContainText(
    "Its first day is not over yet.",
  );
  await page.getByRole("button", { name: "24h" }).click();
  await expect(panel(page, "Calls per hour")).toContainText(
    "Its first hour is not over yet.",
  );
});

test("a time that could not be loaded leaves the others", async ({ page }) => {
  await countCalls(page, ordinary);
  await holdTokens(page);
  let isBroken = true;
  await page.route(COUNTS, (route) =>
    isBroken && route.request().url().includes("period=year")
      ? route.fulfill({ status: 503, json: {} })
      : route.fallback(),
  );
  await page.goto("/project/swap");
  await expect(panel(page, "Calls per day")).toContainText("Total 300,000");
  await page.getByRole("button", { name: "1y" }).click();
  const lost = page.getByText("Could not load how often it was called.");
  await expect(lost).toBeVisible();
  await expect(bars(page)).toHaveCount(0);
  // the numbers of the week have nothing to do with it
  await expect(stat(page, "Calls in 7 days")).toContainText("70,000");
  await page.getByRole("button", { name: "30d" }).click();
  await expect(panel(page, "Calls per day")).toContainText("Total 300,000");
  await expect(lost).toHaveCount(0);

  await page.getByRole("button", { name: "1y" }).click();
  await expect(lost).toBeVisible();
  isBroken = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await page.clock.runFor(5000);
  await expect(panel(page, "Calls per week")).toContainText("Total 3,640,000");
});

test("leads on to others that do the same, or something alike", async ({
  page,
}) => {
  const others = [
    ["Alpha Pay", "payments", 5000],
    ["Beta Wallet", "wallet", 0],
    ["Coin Desk", "exchange", 0],
    ["Delta Wallet", "wallet", 300],
    ["Echo Pay", "payments", 200],
    ["Foxtrot Exchange", "exchange", 100],
    ["Golf Exchange", "exchange", 50],
  ] as const;
  const idOf = (name: string) => name.toLowerCase().replace(" ", "-");
  await labelWith(page, {
    names: [
      ...LIST.names,
      ...others.map(([name], index) =>
        known(contractOf(50 + index), name, idOf(name)),
      ),
    ],
    projects: [
      ...LIST.projects,
      ...others.map(([name, kind]) => ({
        id: idOf(name),
        name,
        kind,
        about: `This is what ${name} does.`,
      })),
    ],
  });
  const [isCounted, count] = wait();
  await countCalls(page, async (contracts, period) => {
    await isCounted;
    return countsOf(
      contracts,
      others.map(([name, , calls], index) => ({
        contract: contractOf(50 + index),
        name,
        calls,
        before: calls,
      })),
      period,
    );
  });
  await page.goto("/project/pocket");
  // which ones are used the most is not known yet
  await expect(tiles(page)).toHaveCount(6);
  await expect(tiles(page).getByRole("link")).toHaveCount(0);
  count();
  await expect(tiles(page).getByRole("link")).toHaveText([
    "Delta Wallet",
    "Beta Wallet",
    "Alpha Pay",
    "Echo Pay",
    "Foxtrot Exchange",
    "Golf Exchange",
  ]);
  await expect(tiles(page).first()).toHaveText(
    "Delta WalletWalletThis is what Delta Wallet does.2,100 calls this week0%",
  );
  const more = panel(page, "More in Payments");
  await expect(
    more.getByRole("link", { name: "All 8 in Payments" }),
  ).toHaveAttribute("href", "/projects?tab=payments");

  // the page of another one begins at its top
  await tiles(page).first().click();
  await expect(page).toHaveURL("/project/delta-wallet");
  await expect(
    page.getByRole("heading", { level: 1, name: "Delta Wallet" }),
  ).toBeInViewport();
  await expect(tiles(page).getByRole("link").first()).toHaveText("Beta Wallet");
  await more.getByRole("link", { name: "All 8 in Payments" }).click();
  await expect(page).toHaveURL("/projects?tab=payments");
  await expect(
    page.getByRole("tab", { name: "Payments 8", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("contracts that something newer replaced come after those in use", async ({
  page,
}) => {
  await labelWith(page, {
    ...LIST,
    names: LIST.names.map((entry) =>
      [POOLS[0], POOLS[4]].includes(entry.address)
        ? { ...entry, tags: ["old"] }
        : entry,
    ),
  });
  await countCalls(page, ordinary);
  await page.goto("/project/swap");
  await panel(page, "Contracts")
    .getByRole("button", { name: "Show 2 more" })
    .click();
  await expect(rows(page, "Contracts").getByRole("link")).toHaveText([
    "Swap router",
    "Swap pool K",
    // still called, which counts for more
    "Swap pool E",
    ..."BCDFGHIJ".split("").map((letter) => `Swap pool ${letter}`),
    "Swap pool A",
  ]);
});

test("whoever comes from all projects has the numbers already", async ({
  page,
}) => {
  const asked = await countCalls(page, ordinary);
  await holdTokens(page);
  const periods = () => asked.map(([period]) => period).toSorted();
  await page.goto("/projects");
  await expect(tiles(page).first()).toContainText("70,000");
  expect(periods()).toEqual(["week"]);
  await page.getByRole("link", { name: "Swap", exact: true }).first().click();
  await expect(rows(page, "Contracts").first()).toHaveAccessibleName(
    "Swap router swap_chained +50% 63,000",
  );
  await expect(panel(page, "Calls per day")).toContainText("Total 300,000");
  expect(periods()).toEqual(["month", "week"]);

  // they grow old like any other, and are better than none
  let isTried = false;
  await page.route(COUNTS, (route) => {
    isTried = true;
    return route.fulfill({ status: 503, json: {} });
  });
  await page.clock.runFor("05:01");
  await expect.poll(() => isTried).toBe(true);
  await page.clock.runFor(5000);
  await expect(page.getByText("Could not load")).toHaveCount(0);
  await expect(panel(page, "Calls per day")).toContainText("Total 300,000");
  await expect(stat(page, "Calls in 7 days")).toContainText("70,000");
});

test("the rest of the contracts comes at once, and that of the tokens in tens", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  const asked = await holdTokens(page);
  await page.goto("/project/swap");
  // the counts put the rows in another order
  await expect(stat(page, "Calls in 7 days")).toContainText("70,000");
  await expect(rows(page, "Contracts")).toHaveCount(10);
  await panel(page, "Contracts")
    .getByRole("button", { name: "Show 2 more" })
    .press("Enter");
  await expect(rows(page, "Contracts")).toHaveCount(12);
  await expect(rows(page, "Contracts").nth(10)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rows(page, "Contracts").nth(10).getByRole("link")).toBeFocused();

  asked.length = 0;
  await page.goto("/project/big-bank");
  const more = panel(page, "Tokens").getByRole("button", { name: "Show" });
  for (const [shown, text] of [
    [5, "Show 10 more of 23"],
    [15, "Show 8 more"],
    [23, "Show fewer"],
  ] as const) {
    await expect(rows(page, "Tokens")).toHaveCount(shown);
    await expect(more).toHaveText(text);
    await expect.poll(() => new Set(asked).size).toBe(shown);
    await more.click();
  }
  await expect(rows(page, "Tokens")).toHaveCount(5);

  // whoever looks at one of them finds the list as it was
  await more.click();
  await rows(page, "Tokens").nth(12).getByRole("link").click();
  await expect(page).toHaveURL(`/asset/FUNDM-${BANK}`);
  await page.goBack();
  await expect(rows(page, "Tokens")).toHaveCount(15);
});

test("a project has only the parts it has something for", async ({ page }) => {
  const asked = await countCalls(page, ordinary);
  await holdTokens(page);
  await page.goto("/project/pocket");
  await expect(rows(page, "Accounts")).toHaveText([/^Pocket.*Wallet$/]);
  await expect(page.getByRole("heading")).toHaveText(["Pocket", "Accounts"]);

  await page.goto("/project/big-bank");
  // nobody holds these, which is a number as well
  await expect(rows(page, "Tokens").first()).toHaveText(/^FUNDA0.*0$/);
  await expect(page.getByRole("heading")).toHaveText(["Big Bank", "Tokens"]);
  await expect(page.getByRole("term")).toHaveCount(0);
  await expect(page.getByText("Could not load")).toHaveCount(0);
  // without a contract of its own only those of others are counted
  expect(asked.every(([period]) => period === "week")).toBe(true);
});

const FUND = "https://communityfund.example/project/library";

test("a project without a known address says so, and who paid for it", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await labelWith(page, {
    ...LIST,
    projects: [
      ...LIST.projects,
      {
        id: "library",
        name: "Library",
        kind: "tool",
        about: "Code to build apps with.",
        funding: [
          { program: "scf-public-goods", round: "Q4 2026", source: FUND },
          { program: "scf-build", round: "#44", source: `${FUND}-2` },
        ],
      },
    ],
  });
  await page.goto("/project/library");
  await expect(page.getByRole("heading")).toHaveText([
    "Library",
    "Contracts and accounts",
    "Funding",
  ]);
  await expect(
    page.getByRole("link", { name: "Do you know one?" }),
  ).toHaveAttribute("href", /template=correction\.yml&title=.*Library/);
  await expect(rows(page, "Funding")).toHaveText([
    "Public Goods AwardQ4 2026",
    "Build Award#44",
  ]);
  const link = page.getByRole("link", { name: "Public Goods Award" });
  await expect(link).toHaveAttribute("href", FUND);
  await expect(link).toHaveAttribute("rel", "noreferrer");
});

test("a project that is no longer online comes with a word of warning", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await labelWith(page, {
    ...LIST,
    projects: LIST.projects.map((project) =>
      project.id === "pocket" ? { ...project, gone: true } : project,
    ),
  });
  const words = page.getByText("This project is no longer online");
  await page.goto("/project/pocket");
  await expect(words).toBeVisible();
  await page.goto("/project/lender");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lender");
  await expect(words).toHaveCount(0);
});

for (const [problem, broken] of [
  ["no answer", { status: 503, json: { error: "try again later" } }],
  ["an answer about another contract", { json: ordinary([POCKET], "week") }],
] as const) {
  test(`${problem} about the calls leaves the names, and says so`, async ({
    page,
  }) => {
    let isBroken = true;
    await countCalls(page, ordinary);
    await holdTokens(page);
    await page.route(COUNTS, (route) =>
      isBroken ? route.fulfill(broken) : route.fallback(),
    );
    await page.goto("/project/swap");
    await expect(page.getByText("Could not load")).toHaveText([
      "Could not load how often it is used.",
    ]);
    await expect(bars(page)).toHaveCount(0);
    await expect(rows(page, "Contracts").first()).toHaveAccessibleName(
      "Swap pool A",
    );
    await expect(panel(page, "Contracts").getByRole("columnheader")).toHaveText(
      ["Contract"],
    );
    await expect(page.getByRole("term").first()).toHaveText("Contracts");
    await expect(stat(page, "Contracts")).toHaveText("Contracts12");
    await expect(stat(page, "In use since")).toHaveCount(0);
    await expect(rows(page, "Tokens").first()).toContainText("12,345");
    await expect(tiles(page)).toHaveText([
      "LenderPeople lend and borrow tokens here.",
    ]);

    isBroken = false;
    await page.getByRole("button", { name: "Try again now" }).click();
    await page.clock.runFor(5000);
    await expect(rows(page, "Contracts").first()).toHaveAccessibleName(
      "Swap router swap_chained +50% 63,000",
    );
    await expect(panel(page, "Calls per day")).toContainText("Total 300,000");
  });
}

test("holders that could not be read are no zero, and are asked for again", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await holdTokens(page);
  let isBroken = true;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      isBroken && route.request().url().includes("=vSWAP")
        ? route.fulfill({ status: 500, json: {} })
        : route.fallback(),
    );
  }
  await page.goto("/project/swap");
  await expect(
    page.getByText("Could not load all holders and supplies."),
  ).toBeVisible();
  await expect(rows(page, "Tokens")).toHaveText([
    /^SWAPSwap Token12,345.*1 billion$/,
    /^vSWAP--$/,
  ]);
  isBroken = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await page.clock.runFor(5000);
  await expect(rows(page, "Tokens").nth(1)).toHaveText(/^vSWAP1.*250\.5$/);
  await expect(page.getByText("Could not load")).toHaveCount(0);
});

test("a project that is not in the list leads to those that are", async ({
  page,
}) => {
  const asked = await countCalls(page, ordinary);
  await page.goto("/project/no-such-project");
  await expect(
    page.getByRole("heading", { level: 1, name: "Unknown project" }),
  ).toBeVisible();
  await expect(
    page.getByText("no-such-project", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "This project is not in the list" }),
  ).toBeVisible();
  await expect(robots(page)).toHaveAttribute("content", "noindex");
  await expect(page.getByRole("link", { name: "Suggest it" })).toHaveAttribute(
    "href",
    `${SOURCE}/issues/new?template=project.yml`,
  );
  expect(asked).toEqual([]);
  await page.getByRole("link", { name: "See all projects" }).click();
  await expect(page).toHaveURL("/projects");
});

for (const [path, target, title] of [
  ["/project/SWAP", "/project/swap", "Swap"],
  ["/projects/swap", "/project/swap", "Swap"],
  ["/project", "/projects", "Projects"],
]) {
  test(`${path} leads to ${target}`, async ({ page }) => {
    await countCalls(page, ordinary);
    await page.goto(path);
    await expect(page).toHaveURL(target);
    await expect(
      page.getByRole("heading", { level: 1, name: title, exact: true }),
    ).toBeVisible();
    // the wrong address does not stay behind in the history
    expect(await page.evaluate(() => window.history.length)).toBe(2);
  });
}

test("a list that could not be read does not call a project unknown", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  let isBroken = true;
  await page.route(LABELS, (route) =>
    isBroken ? route.abort() : route.fallback(),
  );
  await page.goto("/project/swap");
  await expect(
    page.getByRole("heading", { name: "Could not load the projects" }),
  ).toBeVisible();
  await expect(page.getByText("Unknown project")).toHaveCount(0);
  isBroken = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await page.clock.runFor(5000);
  await expect(
    page.getByRole("heading", { level: 1, name: "Swap" }),
  ).toBeVisible();
});

for (const [network, label] of [
  ["testnet", "Testnet"],
  ["futurenet", "Futurenet"],
]) {
  test(`${label} has no projects, and leads to the page on Mainnet`, async ({
    page,
  }) => {
    await countCalls(page, ordinary);
    await page.goto(`/project/swap?network=${network}`);
    await expect(
      page.getByRole("heading", {
        name: "The list of projects covers Mainnet only",
      }),
    ).toBeVisible();
    await expect(page.getByText(`On ${label} you can look up`)).toBeVisible();
    await expect(robots(page)).toHaveAttribute("content", "noindex");
    await page.getByRole("link", { name: "Open this page on Mainnet" }).click();
    await expect(page).toHaveURL("/project/swap");
    await expect(
      page.getByRole("heading", { level: 1, name: "Swap" }),
    ).toBeVisible();
  });
}

for (const width of [320, 820, 1280]) {
  test(`nothing moves at ${width}px when the numbers arrive`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const [isCounted, count] = wait();
    // nobody called one of them more than another, so none goes elsewhere
    await countCalls(page, async (contracts, period) => {
      await isCounted;
      return countsOf(
        contracts,
        contracts.map((contract) => ({
          contract,
          name: "a_function_with_a_long_name_for_all",
          calls: 123_456,
          before: 1000,
          firstCalledAt: LONG_AGO,
        })),
        period,
      );
    });
    await holdTokens(page);
    for (const pattern of HORIZON_PROVIDERS) {
      await page.route(pattern, async (route) => {
        await isCounted;
        return route.fallback();
      });
    }
    await page.goto("/project/swap");
    await expect(rows(page, "Contracts")).toHaveCount(10);
    await expect(rows(page, "Tokens").first()).toContainText("Swap Token");
    // words get another width with it
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const all = "h1, h2, dt, th, tr, tr a";
    const before = await places(page, all);
    count();
    await expect(stat(page, "Calls in 7 days")).toContainText("10,370,304");
    await expect(panel(page, "Calls per day")).toContainText("44,444,160");
    await expect(rows(page, "Tokens").first()).toContainText("12,345");
    expect(await places(page, all)).toEqual(before);
  });
}

for (const width of [390, 820, 1280]) {
  test(`the page has its room at ${width}px before the list is there`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const [isListed, list] = wait();
    await countCalls(page, ordinary);
    // most have few enough links for one line of them on a phone
    await labelWith(page, {
      ...LIST,
      projects: [LIST.projects[1], { ...SWAP, docs: undefined }],
    });
    await page.route(LABELS, async (route) => {
      await isListed;
      return route.fallback();
    });
    await page.goto("/project/swap");
    await expect(rows(page, "Contracts")).toHaveCount(10);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // the numbers at the top, the title of the chart, and the title and the
    // columns of the first list
    const outline = async () =>
      (await places(page, "dt, h2, th"))
        .slice(0, 4 + 1 + 1 + 5)
        .map(([, top]) => top);
    const before = await outline();
    list();
    await expect(stat(page, "Calls in 7 days")).toContainText("70,000");
    expect(await outline()).toEqual(before);
  });
}

for (const width of [320, 390, 1280]) {
  test(`fits a screen of ${width}px, however much there is to say`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const name = "The Association of People Who Swap Tokens and Never Stop";
    const pools = POOLS.map((pool, index) => ({
      ...known(pool, "", "swap"),
      name: `Swap pool of the Argentine peso and the Peruvian sol ${index}`,
    }));
    await labelWith(page, {
      names: [
        ...pools,
        known(ROUTER, "W".repeat(60), "swap"),
        known(TREASURY, name, "swap", "service"),
        known(ISSUER, "Swap", "swap", "issuer"),
      ],
      projects: [
        {
          ...SWAP,
          name,
          about: `${"swapping ".repeat(12)}.`,
          website: `https://${"swap-".repeat(11)}s.example`,
          source_code: `https://github.com/${"swap".repeat(30)}`,
          tokens: ["WWWWWWWWWWWW", "MMMMMMMMMMMM", "SWAP"].map(
            (code) => `${code}-${ISSUER}`,
          ),
        },
        {
          ...SWAP,
          id: "other",
          name: "W".repeat(60),
          about: "swap".repeat(40),
        },
      ],
      reports: [
        {
          address: POOLS[0],
          note: "Takes everything.",
          source: `${SOURCE}/issues/7`,
        },
      ],
    });
    await countCalls(page, (contracts, period) =>
      countsOf(
        contracts,
        contracts.map((contract, index) => ({
          contract,
          name: "W".repeat(32),
          calls: 1_600_000 - index,
          before: 4,
          firstCalledAt: LONG_AGO,
        })),
        period,
      ),
    );
    await holdTokens(page);
    await page.goto("/project/swap");
    await expect(stat(page, "Calls in 7 days")).toContainText("134,399,538");
    await expect(panel(page, "Calls per day")).toContainText("575,998,020");
    await expect(rows(page, "Tokens").first()).toContainText("922.3 billion");

    for (const list of ["Contracts", "Tokens", "Accounts"]) {
      for (const row of await rows(page, list).all()) {
        await row.scrollIntoViewIfNeeded();
        for (const part of await row
          .locator("a:visible, .font-mono:visible")
          .all()) {
          await expect(part).toBeInViewport({ ratio: 1 });
        }
      }
    }
    expect(await sideways(page)).toEqual([]);

    // names that begin alike are told apart by their end, so none is cut, and
    // the mark on each is no wider than its name
    const cut = await rows(page, "Contracts")
      .locator("[data-address]")
      .evaluateAll((all) =>
        all
          .filter((address) => {
            const link = address.querySelector("a")!;
            const cell = address.closest("td")!.getBoundingClientRect();
            return (
              link.scrollWidth > link.clientWidth + 1 ||
              address.getBoundingClientRect().right > cell.right
            );
          })
          .map((address) => address.textContent),
      );
    expect(cut).toEqual([]);
  });
}
