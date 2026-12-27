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
  LABELS,
  labelWith,
  places,
  sideways,
  wait,
  type CalledContract,
} from "./hermetic";

const ROUTER = contractOf(1);
const POOLS = Array.from({ length: 11 }, (_, index) => contractOf(20 + index));
const [ISSUER, TREASURY, DESK, POCKET, BANK] = [1, 2, 3, 4, 5].map(accountOf);

const SOURCE = "https://github.com/soroscan-io/address-labels";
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

const ordinary = (contracts: string[]) => countsOf(contracts, CALLED);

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
    "People swap one token for another here, and pay a small part of it for that. What belongs to it on Stellar, and how much it is used.",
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
    "Contracts123 called this week",
  );
  await expect(stat(page, "Tokens")).toHaveText("Tokens2SWAP, vSWAP");
  await expect(stat(page, "In use since")).toHaveText("In use sinceJul 2024");

  for (const [index, name] of [
    "Swap router swap_chained +50% 63,000",
    "Swap pool K deposit New 6,300",
    "Swap pool E withdraw -50% 700",
    "Swap pool A - - 0",
    "Swap pool B - - 0",
  ].entries()) {
    await expect(rows(page, "Contracts").nth(index)).toHaveAccessibleName(name);
  }
  await expect(rows(page, "Tokens")).toHaveText([
    /^SWAPSwap Token12,345.*1 billion$/,
    /^vSWAP-1.*250\.5$/,
  ]);
  // the issuer stands with its tokens already
  await expect(rows(page, "Accounts")).toHaveText([
    /^Swap treasury.*Service$/,
    /^Swap desk.*Exchange$/,
  ]);
  expect(asked).toEqual([[...POOLS, ROUTER]]);

  await expect(page.getByRole("heading")).toHaveText([
    "Swap",
    "Contracts",
    "Tokens",
    "Accounts",
    "About Swap",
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

  const contracts = rows(page, "Contracts");
  await expect(contracts.filter({ hasText: "Swap pool A" })).toContainText(
    "Do not use",
  );
  await expect(contracts.filter({ hasText: "Do not use" })).toHaveCount(1);
});

test("its links say where they lead, and tell nobody where one comes from", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/project/swap");
  const about = panel(page, "About Swap");
  await expect(about).toContainText(
    "KindDeFiWebsiteswap.exampleDocsswap.example/docsSource codegithub.com/swap-example",
  );
  const summary = page
    .getByText(
      "People swap one token for another here, and pay a small part of it for that.",
    )
    .locator("../..");
  for (const [place, links] of [
    [
      summary,
      [
        ["swap.example", "https://www.swap.example"],
        ["Docs", "https://swap.example/docs/"],
        ["Source code", "https://github.com/swap-example"],
      ],
    ],
    [
      about,
      [
        ["swap.example", "https://www.swap.example"],
        ["swap.example/docs", "https://swap.example/docs/"],
        ["github.com/swap-example", "https://github.com/swap-example"],
        [
          "Tell us",
          `${SOURCE}/issues/new?template=correction.yml&title=correction%3A+Swap&address=Swap`,
        ],
      ],
    ],
  ] as const) {
    for (const [name, href] of links) {
      const link = place.getByRole("link", { name, exact: true });
      await expect(link).toHaveAttribute("href", href);
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(link).toHaveAttribute("rel", "noreferrer");
    }
  }
});

test("whoever comes from all projects has the numbers already", async ({
  page,
}) => {
  const asked = await countCalls(page, ordinary);
  await holdTokens(page);
  // with a contract of another project the two pages need different counts
  const other = known(contractOf(2), "Pocket lock", "pocket");
  await labelWith(page, { ...LIST, names: [...LIST.names, other] });
  await page.goto("/projects");
  await expect(stat(page, "Calls in 7 days")).toContainText("70,000");
  await page.getByRole("link", { name: "Swap", exact: true }).click();
  await expect(rows(page, "Contracts").first()).toHaveAccessibleName(
    "Swap router swap_chained +50% 63,000",
  );
  expect(asked).toHaveLength(1);

  // they grow old like any other
  await page.clock.runFor("05:01");
  await expect.poll(() => asked.length).toBe(2);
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
    [10, "Show 10 more of 23"],
    [20, "Show 3 more"],
    [23, "Show fewer"],
  ] as const) {
    await expect(rows(page, "Tokens")).toHaveCount(shown);
    await expect(more).toHaveText(text);
    await expect.poll(() => new Set(asked).size).toBe(shown);
    await more.click();
  }
  await expect(rows(page, "Tokens")).toHaveCount(10);

  // whoever looks at one of them finds the list as it was
  await more.click();
  await rows(page, "Tokens").nth(15).getByRole("link").click();
  await expect(page).toHaveURL(`/asset/FUNDP-${BANK}`);
  await page.goBack();
  await expect(rows(page, "Tokens")).toHaveCount(20);
});

test("a project has only the parts it has something for", async ({ page }) => {
  const asked = await countCalls(page, ordinary);
  await holdTokens(page);
  await page.goto("/project/pocket");
  await expect(rows(page, "Accounts")).toHaveText([/^Pocket.*Wallet$/]);
  await expect(page.getByRole("heading")).toHaveText([
    "Pocket",
    "Accounts",
    "About Pocket",
  ]);
  await expect(panel(page, "About Pocket")).toHaveText(
    "About PocketKindWalletSomething is wrong? Tell us",
  );

  await page.goto("/project/big-bank");
  // nobody holds these, which is a number as well
  await expect(rows(page, "Tokens").first()).toHaveText(/^FUNDA-0.*0$/);
  await expect(page.getByRole("heading")).toHaveText([
    "Big Bank",
    "Tokens",
    "About Big Bank",
  ]);
  await expect(page.getByRole("term")).toHaveText(["Kind", "Website"]);
  await expect(page.getByText("Could not load")).toHaveCount(0);
  // without a contract there is nothing to count
  expect(asked).toEqual([]);
});

for (const [problem, broken] of [
  ["no answer", { status: 503, json: { error: "try again later" } }],
  ["an answer about another contract", { json: ordinary([POCKET]) }],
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
    await expect(
      page.getByText("Could not load how often it is used."),
    ).toBeVisible();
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

    isBroken = false;
    await page.getByRole("button", { name: "Try again now" }).click();
    await page.clock.runFor(5000);
    await expect(rows(page, "Contracts").first()).toHaveAccessibleName(
      "Swap router swap_chained +50% 63,000",
    );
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
    /^vSWAP---$/,
  ]);
  isBroken = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await page.clock.runFor(5000);
  await expect(rows(page, "Tokens").nth(1)).toHaveText(/^vSWAP-1.*250\.5$/);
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

for (const [path, target] of [
  ["/project/SWAP", "/project/swap"],
  ["/projects/swap", "/project/swap"],
  ["/project", "/projects"],
]) {
  test(`${path} leads to ${target}`, async ({ page }) => {
    await countCalls(page, ordinary);
    await page.goto(path);
    await expect(page).toHaveURL(target);
    await expect(stat(page, "Calls in 7 days")).toContainText("70,000");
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
    await countCalls(page, async (contracts) => {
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
    await page.route(LABELS, async (route) => {
      await isListed;
      return route.fallback();
    });
    await page.goto("/project/swap");
    await expect(rows(page, "Contracts")).toHaveCount(10);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // the numbers at the top, and the title and the columns of the first list
    const outline = async () =>
      (await places(page, "dt, h2, th"))
        .slice(0, 4 + 1 + 5)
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
      ],
      reports: [
        {
          address: POOLS[0],
          note: "Takes everything.",
          source: `${SOURCE}/issues/7`,
        },
      ],
    });
    await countCalls(page, (contracts) =>
      countsOf(
        contracts,
        contracts.map((contract, index) => ({
          contract,
          name: "W".repeat(32),
          calls: 1_600_000 - index,
          before: 4,
          firstCalledAt: LONG_AGO,
        })),
      ),
    );
    await holdTokens(page);
    await page.goto("/project/swap");
    await expect(stat(page, "Calls in 7 days")).toContainText("134,399,538");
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
