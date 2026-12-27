import { expect, test, type Page } from "@playwright/test";
import {
  accountOf,
  blockLiveHosts,
  contractOf,
  countCalls,
  COUNTS,
  countsOf,
  LABELS,
  labelWith,
  LOGO,
  places,
  sideways,
  wait,
  type CalledContract,
} from "./hermetic";

const [ROUTER, POOL, LENDER, FEED, GATE, GAME] = [1, 2, 3, 4, 5, 6].map(
  contractOf,
);
const [FUND, HOUSE, POCKET, SHELTER, TREASURY] = [1, 2, 3, 4, 5].map(accountOf);

const known = (address: string, name: string, project: string) => ({
  address,
  name,
  kind: "service",
  source: "https://github.com/soroscan-io/address-labels",
  project,
});

const LIST = {
  names: [
    known(FUND, "Alpha Fund issuer", "alpha-fund"),
    known(GAME, "Blocks game", "blocks"),
    known(HOUSE, "Coin House issuer", "coin-house"),
    known(GATE, "Gate", "gate"),
    known(LENDER, "Lender", "lender"),
    known(POCKET, "Pocket", "pocket"),
    known(FEED, "Price Feed", "price-feed"),
    known(SHELTER, "Shelter", "shelter"),
    known(POOL, "Swap pool", "swap"),
    known(ROUTER, "Swap router", "swap"),
    known(TREASURY, "Swap treasury", "swap"),
  ],
  // by name, as in the public list
  projects: [
    {
      id: "alpha-fund",
      name: "Alpha Fund",
      kind: "rwa",
      about: "Shares of a fund that holds bonds.",
      tokens: ["ALPHA", "BETA", "GAMMA", "DELTA", "OMEGA"].map(
        (code) => `${code}-${FUND}`,
      ),
    },
    {
      id: "blocks",
      name: "Blocks",
      kind: "game",
      about: "A game in which people stack blocks.",
    },
    {
      id: "coin-house",
      name: "Coin House",
      kind: "stablecoin",
      about: "Issues a token worth one euro.",
      tokens: [`EURX-${HOUSE}`],
    },
    {
      id: "gate",
      name: "Gate",
      kind: "bridge",
      about: "Moves tokens to other networks.",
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
    {
      id: "price-feed",
      name: "Price Feed",
      kind: "oracle",
      about: "Brings prices from outside.",
    },
    {
      id: "shelter",
      name: "Shelter",
      kind: "insurance",
      about: "People insure what they hold here.",
    },
    {
      id: "swap",
      name: "Swap",
      kind: "defi",
      about: "People swap tokens here.",
      logo: LOGO,
      website: "https://www.swap.example",
    },
  ],
};

const LONG_AGO = "2024-07-01T12:00:00Z";
const CALLED: CalledContract[] = [
  {
    contract: ROUTER,
    name: "swap",
    calls: 9000,
    before: 6000,
    firstCalledAt: LONG_AGO,
  },
  {
    contract: POOL,
    name: "deposit",
    calls: 900,
    before: 600,
    firstCalledAt: "2026-12-24T07:00:00Z",
  },
  {
    contract: LENDER,
    name: "borrow",
    calls: 4500,
    before: 0,
    firstCalledAt: "2026-12-23T09:00:00Z",
  },
  {
    contract: GATE,
    name: "send",
    calls: 300,
    before: 600,
    firstCalledAt: LONG_AGO,
  },
  {
    contract: FEED,
    name: "set_price",
    calls: 300,
    before: 300,
    firstCalledAt: LONG_AGO,
  },
];

const ordinary = (contracts: string[]) => countsOf(contracts, CALLED);

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await page.clock.install({ time: new Date("2026-12-26T19:20:00Z") });
  await labelWith(page, LIST);
});

/** A number at the top of the page, with what stands below it. */
const stat = (page: Page, name: string) =>
  page
    .getByRole("term")
    .filter({ hasText: new RegExp(`^${name}$`) })
    .locator("..");

const rows = (page: Page) => page.locator("tbody").getByRole("row");
const names = (page: Page) =>
  rows(page).locator("td:first-child").getByRole("link");
const link = (page: Page) =>
  page.getByRole("banner").getByRole("link", { name: "Projects" });

test("says who builds on Stellar, what they offer and how much it is used", async ({
  page,
}) => {
  const asked = await countCalls(page, ordinary);
  await page.goto("/projects");

  await expect(
    page.getByRole("heading", { level: 1, name: "Projects" }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Projects on Stellar - Soroscan");
  await expect(
    page.getByText(
      "Who builds on Stellar, what they offer, and which contracts are theirs.",
    ),
  ).toBeVisible();
  await expect(stat(page, "Projects")).toHaveText("Projects9");
  await expect(stat(page, "Contracts")).toHaveText("Contracts6with a name");
  await expect(stat(page, "Tokens")).toHaveText("Tokens6");
  await expect(stat(page, "Calls in 7 days")).toHaveText(
    "Calls in 7 days105,000+100%on the week before",
  );

  // the most called first, then by name whoever was not called at all
  for (const [index, name] of [
    "Swap DeFi People swap tokens here. - 2 +50% 69,300",
    "Lender DeFi People lend and borrow tokens here. - 1 New 31,500",
    "Gate Bridge Moves tokens to other networks. - 1 -50% 2,100",
    "Price Feed Oracle Brings prices from outside. - 1 0% 2,100",
    "Alpha Fund Real-world assets Shares of a fund that holds bonds. ALPHA BETA GAMMA 2 more - - - -",
    "Blocks Game A game in which people stack blocks. - 1 - 0",
    "Coin House Stablecoin Issues a token worth one euro. EURX - - - -",
    "Pocket Wallet A wallet to hold and send tokens. - - - - -",
    "Shelter Insurance People insure what they hold here. - - - - -",
  ].entries()) {
    await expect(rows(page).nth(index)).toHaveAccessibleName(name);
  }
  await expect(rows(page)).toHaveCount(9);
  expect(asked).toEqual([[GAME, GATE, LENDER, FEED, POOL, ROUTER]]);

  const suggest = page.getByRole("link", { name: "Suggest it" });
  await expect(suggest).toHaveAttribute(
    "href",
    "https://github.com/soroscan-io/address-labels/issues/new?template=project.yml",
  );
  await expect(suggest).toHaveAttribute("target", "_blank");
  await expect(suggest).toHaveAttribute("rel", "noreferrer");

  await names(page).first().click();
  await expect(page).toHaveURL("/project/swap");
});

for (const [search, tab, title, about, members, columns] of [
  [
    "?tab=defi",
    "DeFi",
    "DeFi projects on Stellar",
    "Lend, borrow, swap and save, with contracts in place of a bank.",
    ["Swap", "Lender"],
    ["Project", "Contracts", "Trend", "Change", "Calls"],
  ],
  [
    "?tab=rwa",
    "Real-world assets",
    "Real-world assets on Stellar",
    "Shares of funds, bonds and other things from outside the network, as tokens.",
    ["Alpha Fund"],
    ["Project", "Tokens"],
  ],
  [
    "?tab=stablecoins",
    "Stablecoins",
    "Stablecoins on Stellar",
    "Tokens that follow the price of a currency, such as the US dollar.",
    ["Coin House"],
    ["Project", "Tokens"],
  ],
  [
    "?tab=payments",
    "Payments",
    "Wallets, exchanges and payments on Stellar",
    "Hold money, send it, and turn it into cash and back.",
    ["Pocket"],
    ["Project"],
  ],
  [
    "?tab=infrastructure",
    "Infrastructure",
    "Bridges, oracles and tools on Stellar",
    "What other projects build on: ways to other networks, prices from outside, tools.",
    ["Gate", "Price Feed"],
    ["Project", "Contracts", "Trend", "Change", "Calls"],
  ],
  [
    "?tab=more",
    "More",
    "More projects on Stellar",
    "Games, foundations and everything else.",
    ["Blocks", "Shelter"],
    ["Project", "Contracts", "Trend", "Change", "Calls"],
  ],
  [
    "?tab=nonsense",
    "All",
    "Projects on Stellar",
    "Who builds on Stellar, what they offer, and which contracts are theirs.",
    [
      "Swap",
      "Lender",
      "Gate",
      "Price Feed",
      "Alpha Fund",
      "Blocks",
      "Coin House",
      "Pocket",
      "Shelter",
    ],
    ["Project", "Tokens", "Contracts", "Trend", "Change", "Calls"],
  ],
] as const) {
  test(`/projects${search} shows the group ${tab}, with what it has`, async ({
    page,
  }) => {
    const asked = await countCalls(page, ordinary);
    await page.goto(`/projects${search}`);
    await expect(
      page.getByRole("tab", { name: tab, exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(about, { exact: true })).toBeVisible();
    await expect(page).toHaveTitle(`${title} - Soroscan`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://soroscan.io/projects${tab === "All" ? "" : search}`,
    );
    await expect(names(page)).toHaveText(members);
    await expect(page.getByRole("columnheader")).toHaveText(columns);
    await expect(stat(page, "Projects")).toHaveText(
      `Projects${members.length}`,
    );
    for (const name of ["Contracts", "Tokens"] as const) {
      await expect(stat(page, name)).toHaveCount(
        columns.some((column) => column === name) ? 1 : 0,
      );
    }
    // its kind says nothing new where all are of the same
    await expect(rows(page).getByText("DeFi")).toHaveCount(
      tab === "All" ? 2 : 0,
    );
    // the next tab is there at once, because all were asked for together
    await page.getByRole("tab", { name: "DeFi" }).click();
    await expect(page).toHaveURL("/projects?tab=defi");
    await expect(stat(page, "Calls in 7 days")).toContainText("100,800");
    expect(asked).toHaveLength(1);
  });
}

test("a group without a project has no tab", async ({ page }) => {
  await countCalls(page, ordinary);
  await labelWith(page, {
    ...LIST,
    projects: LIST.projects.filter(({ kind }) => kind !== "defi"),
  });
  await page.goto("/projects?tab=defi");
  await expect(names(page)).toHaveCount(7);
  await expect(page.getByRole("tab")).toHaveText([
    "All",
    "Stablecoins",
    "Payments",
    "Real-world assets",
    "Infrastructure",
    "More",
  ]);
  await expect(page.getByRole("tab", { name: "All" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

for (const [problem, broken] of [
  ["no answer", { status: 503, json: { error: "try again later" } }],
  [
    "an answer with a hole in it",
    { json: { ...ordinary([ROUTER]), contracts: [{ contract: ROUTER }] } },
  ],
] as const) {
  test(`${problem} about the calls leaves the list, by name and without them`, async ({
    page,
  }) => {
    let isBroken = true;
    let asked = 0;
    await countCalls(page, ordinary);
    await page.route(COUNTS, (route) => {
      asked += 1;
      return isBroken ? route.fulfill(broken) : route.fallback();
    });
    await page.goto("/projects");
    await expect(
      page.getByText("Could not load how often they are used."),
    ).toBeVisible();
    await expect(names(page)).toHaveText(LIST.projects.map(({ name }) => name));
    await expect(page.getByRole("columnheader")).toHaveText([
      "Project",
      "Tokens",
      "Contracts",
    ]);
    await expect(stat(page, "Calls in 7 days")).toHaveCount(0);
    await expect(stat(page, "Contracts")).toContainText("6");

    // a server in trouble is not asked twice before somebody wants it
    expect(asked).toBe(1);
    isBroken = false;
    await page.getByRole("button", { name: "Try again now" }).click();
    await page.clock.runFor(5000);
    await expect(names(page).first()).toHaveText("Swap");
    await expect(stat(page, "Calls in 7 days")).toContainText("105,000");
  });
}

test("a list that could not be read says so, and comes with another try", async ({
  page,
}) => {
  const asked = await countCalls(page, ordinary);
  let isBroken = true;
  await page.route(LABELS, (route) =>
    isBroken ? route.fulfill({ status: 500, body: "no" }) : route.fallback(),
  );
  await page.goto("/projects");
  await expect(
    page.getByRole("heading", { name: "Could not load the projects" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Soroscan keeps this in a public list on GitHub, which gave",
    ),
  ).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  expect(asked).toEqual([]);

  isBroken = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await page.clock.runFor(5000);
  await expect(names(page)).toHaveCount(9);
});

test("without a project in the list the page says so, and nothing leads to it", async ({
  page,
}) => {
  const asked = await countCalls(page, ordinary);
  await labelWith(page, { names: LIST.names });
  await page.goto("/projects");
  await expect(
    page.getByRole("heading", {
      name: "The list of projects is not there yet",
    }),
  ).toBeVisible();
  await expect(link(page)).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    "noindex",
  );
  expect(asked).toEqual([]);
  await page
    .getByRole("link", { name: "See which contracts are used the most" })
    .click();
  await expect(page).toHaveURL("/contracts");
});

for (const [network, label] of [
  ["testnet", "Testnet"],
  ["futurenet", "Futurenet"],
]) {
  test(`${label} has no list, and leads to the one of Mainnet`, async ({
    page,
  }) => {
    const asked = await countCalls(page, ordinary);
    await page.goto(`/projects?tab=defi&network=${network}`);
    await expect(
      page.getByRole("heading", {
        name: "The list of projects covers Mainnet only",
      }),
    ).toBeVisible();
    await expect(page.getByText(`On ${label} you can look up`)).toBeVisible();
    await expect(link(page)).toHaveCount(0);
    const robots = page.locator('meta[name="robots"]');
    await expect(robots).toHaveAttribute("content", "noindex");
    expect(asked).toEqual([]);

    await page.getByRole("link", { name: "Open this page on Mainnet" }).click();
    await expect(page).toHaveURL("/projects?tab=defi");
    await expect(names(page)).toHaveText(["Swap", "Lender"]);
    await expect(robots).toHaveCount(0);
  });
}

for (const width of [320, 820, 1280]) {
  test(`nothing moves at ${width}px when the numbers arrive`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    // the numbers glide into their places otherwise
    await page.emulateMedia({ reducedMotion: "reduce" });
    const [isCounted, count] = wait();
    // the most called are the first by name as well, and the last has no
    // contract, so that no row has a reason to go elsewhere
    await countCalls(page, async (contracts) => {
      await isCounted;
      return countsOf(
        contracts,
        [GAME, GATE, LENDER, FEED].map((contract, index) => ({
          contract,
          name: "transfer",
          calls: 123_456 - index,
          before: 1000,
          firstCalledAt: LONG_AGO,
        })),
      );
    });
    await labelWith(page, {
      ...LIST,
      projects: LIST.projects.filter(({ id }) =>
        ["blocks", "gate", "lender", "price-feed", "shelter"].includes(id),
      ),
    });
    await page.goto("/projects");
    await expect(names(page)).toHaveCount(5);
    // words get another width with it
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const before = await places(page, "h1, dt, th, tr, tr a");
    count();
    await expect(stat(page, "Calls in 7 days")).toContainText("3,456,726");
    expect(await places(page, "h1, dt, th, tr, tr a")).toEqual(before);
  });
}

for (const width of [320, 820, 1280]) {
  test(`the list has its room at ${width}px before it is there`, async ({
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
    await page.goto("/projects");
    await expect(rows(page)).toHaveCount(10);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const before = await places(page, "h1, [role=tab], dt, th");
    list();
    await expect(names(page)).toHaveCount(9);
    expect(await places(page, "h1, [role=tab], dt, th")).toEqual(before);
  });
}

for (const width of [320, 390, 1280]) {
  test(`fits a screen of ${width}px, whatever is in the list`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await countCalls(page, (contracts) =>
      countsOf(contracts, [
        {
          contract: ROUTER,
          name: "swap",
          calls: 1_877_576,
          before: 4,
          firstCalledAt: LONG_AGO,
        },
      ]),
    );
    await labelWith(page, {
      names: LIST.names,
      projects: [
        {
          ...LIST.projects.at(-1),
          name: "The Association of People Who Swap Tokens",
          kind: "stablecoin",
          about: `${"swapping ".repeat(12)}.`,
          tokens: ["WWWWWWWWWWWW", "MMMMMMMMMMMM", "ABCDEFGHIJKL", "A"].map(
            (code) => `${code}-${TREASURY}`,
          ),
        },
        { ...LIST.projects[0], name: "W".repeat(60), about: "W".repeat(200) },
      ],
    });
    await page.goto("/projects");
    await expect(stat(page, "Calls in 7 days")).toContainText("13,143,032");
    for (const tab of await page.getByRole("tab").all()) {
      await expect(tab).toBeInViewport({ ratio: 1 });
    }
    for (const row of await rows(page).all()) {
      await row.scrollIntoViewIfNeeded();
      for (const part of await row
        .locator("a:visible, .font-mono:visible")
        .all()) {
        await expect(part).toBeInViewport({ ratio: 1 });
      }
    }
    expect(await sideways(page)).toEqual([]);
  });
}

test("what a project says about itself stays text, and calls nobody", async ({
  page,
}) => {
  const hosts = new Set<string>();
  page.on("request", (request) => hosts.add(new URL(request.url()).hostname));
  await countCalls(page, ordinary);
  await labelWith(page, {
    names: LIST.names,
    projects: [
      {
        ...LIST.projects.at(-1),
        name: "Swap\u202E<b>",
        kind: "<i>new",
        about: `Swap <img src=x>\u0007${" and swap".repeat(20)}`,
        logo: "https://www.swap.example/logo.png",
        website: "https://www.swap.example/",
      },
    ],
  });
  await page.goto("/projects");
  await expect(names(page)).toHaveText(["Swap\uFFFD<b>"]);
  const row = rows(page).first();
  await expect(row).toContainText("<i>new");
  await expect(row).toContainText("Swap <img src=x>\uFFFD and swap");
  await expect(row.locator("[src=x], b, i")).toHaveCount(0);
  await expect(stat(page, "Calls in 7 days")).toContainText("69,300");
  await names(page).first().click();
  await expect(page).toHaveTitle("Swap\uFFFD<b> on Stellar - Soroscan");
  await expect(page.getByRole("link", { name: "swap.example" })).toHaveCount(2);
  await page.waitForLoadState("networkidle");
  expect([...hosts].filter((host) => host.includes("swap.example"))).toEqual(
    [],
  );
});

test("the logo of a project stands wherever the project does", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  const logos = page.locator(`img[src="${LOGO}"]`);
  const widths = () =>
    logos.evaluateAll((all) =>
      all.map((logo) => {
        const { naturalWidth, clientWidth } = logo as HTMLImageElement;
        return naturalWidth > 0 && clientWidth;
      }),
    );
  await page.goto("/projects");
  await expect.poll(widths).toEqual([32]);
  // square, so that none of the drawing is cut off, and no token is like it
  await expect(logos).toHaveCSS("border-radius", "22%");
  await names(page).getByText("Swap").click();
  await expect(page).toHaveURL("/project/swap");
  // the second one lies behind the title
  await expect.poll(async () => (await widths()).sort()).toEqual([256, 64]);

  await page.goto(`/contract/${ROUTER}`);
  await expect(
    page.getByText("Service contract").locator("..").locator(logos),
  ).toBeVisible();
  await page.keyboard.press("/");
  await page.keyboard.type("swap");
  await expect(
    page.getByRole("option", { name: "Swap Project" }).locator(logos),
  ).toBeVisible();
});

test("the header leads there from every page, and says where you are", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/secret-key");
  await expect(
    page.getByRole("banner").getByRole("link", { name: /^(Con|Pro|API)/ }),
  ).toHaveText(["Contracts", "Projects", "API"]);
  await expect(link(page)).not.toHaveAttribute("aria-current");
  await link(page).click();
  await expect(page).toHaveURL("/projects");
  await expect(link(page)).toHaveAttribute("aria-current", "page");

  // one project is none of them, and all three fit beside the search
  await names(page).getByText("Swap").click();
  await expect(page).toHaveURL("/project/swap");
  await expect(link(page)).not.toHaveAttribute("aria-current");
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(link(page)).toBeInViewport({ ratio: 1 });
  expect(await sideways(page)).toEqual([]);
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(link(page)).toBeHidden();
});

test("a keyboard goes from the groups to each project in turn", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await expect(names(page).first()).toHaveText("Swap");
  await page.getByRole("tab", { name: "All" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL("/projects?tab=defi");
  await expect(names(page)).toHaveText(["Swap", "Lender"]);
  for (const name of ["Swap", "Lender"]) {
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(names(page).filter({ hasText: name })).toBeFocused({
        timeout: 100,
      });
    }).toPass({ timeout: 5000 });
  }
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Suggest it" })).toBeFocused();
});
