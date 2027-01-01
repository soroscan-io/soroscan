import { expect, test, type Locator, type Page } from "@playwright/test";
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
const SECRET = "SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X";

const known = (address: string, name: string, project: string) => ({
  address,
  name,
  kind: "service",
  source: "https://github.com/soroscan-io/directory",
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
      source_code: "https://github.com/gate-example",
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
      source_code: "https://github.com/swap-example",
      tokens: [`SWP-${TREASURY}`],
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
    calls: 400,
    before: 300,
    firstCalledAt: "2026-11-05T09:00:00Z",
  },
];

const ordinary = (contracts: string[]) => countsOf(contracts, CALLED);

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await page.clock.install({ time: new Date("2026-12-26T19:20:00Z") });
  await labelWith(page, LIST);
});

const BY_NAME = LIST.projects.map(({ name }) => name);
const BY_USE = [
  "Swap",
  "Lender",
  "Price Feed",
  "Gate",
  "Alpha Fund",
  "Blocks",
  "Coin House",
  "Pocket",
  "Shelter",
];

const part = (page: Page, title: string) =>
  page.locator("section", {
    has: page.getByRole("heading", { level: 2, name: title, exact: true }),
  });
const tiles = (place: Page | Locator) => place.locator("ul > li");
const rows = (page: Page) => page.locator("tbody").getByRole("row");
/** The link of each project, in tiles as well as in a list. */
const names = (page: Page) =>
  page.locator("main ul > li a, main tbody td:first-child a");
const field = (page: Page) =>
  page.getByRole("searchbox", { name: "Search projects" });
/** How many there are, and why these ones in this order. */
const found = (page: Page) =>
  page.getByRole("heading", { level: 2, name: /project|match/ });
const reason = (page: Page) => page.locator("section > header > p");
/** What is read out to somebody who cannot see the page. */
const said = (page: Page) => page.locator("main").getByRole("status").last();
const sortMenu = (page: Page) => page.getByRole("button", { name: /^Order:/ });
const filterMenu = (page: Page) =>
  page.getByRole("button", { name: /^Show only:/ });
const link = (page: Page) =>
  page.getByRole("banner").getByRole("link", { name: "Projects" });

test("shows some of everything to whoever does not know yet what to look for", async ({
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
  await expect(field(page)).toHaveAttribute("placeholder", "Search 9 projects");
  await expect(page.getByRole("tab")).toHaveText([
    "All 9",
    "DeFi 2",
    "Stablecoins 1",
    "Payments 1",
    "Real-world assets 1",
    "Apps 1",
    "Infrastructure 2",
    "More 1",
  ]);

  for (const [title, members] of [
    // the largest growth goes first, and few calls are no growth
    [
      "Rising this week",
      [
        "SwapDeFiPeople swap tokens here.69,300 calls this week+50%",
        "Price FeedOracleBrings prices from outside.2,800 calls this week+33%",
      ],
    ],
    [
      "New",
      [
        "LenderDeFiPeople lend and borrow tokens here.31,500 calls this weeksince Dec 23",
        "Price FeedOracleBrings prices from outside.2,800 calls this weeksince Nov 5",
      ],
    ],
    // where all are of the same kind, it says nothing about one of them
    [
      "DeFi",
      [
        "SwapPeople swap tokens here.69,300 calls this week+50%",
        "LenderPeople lend and borrow tokens here.31,500 calls this weekNew",
      ],
    ],
    ["Stablecoins", ["Coin HouseIssues a token worth one euro.EURX"]],
    ["Payments", ["PocketWalletA wallet to hold and send tokens."]],
    [
      "Real-world assets",
      ["Alpha FundShares of a fund that holds bonds.ALPHABETAGAMMA2 more"],
    ],
    [
      "Apps",
      [
        "BlocksGameA game in which people stack blocks.Not called directly this week",
      ],
    ],
    [
      "Infrastructure",
      [
        "Price FeedOracleBrings prices from outside.2,800 calls this week+33%",
        "GateBridgeMoves tokens to other networks.2,100 calls this week-50%",
      ],
    ],
    ["More", ["ShelterInsurancePeople insure what they hold here."]],
  ] as const) {
    await expect(tiles(part(page, title))).toHaveText([...members]);
  }
  await expect(part(page, "DeFi")).toContainText(
    "Lend, borrow, swap and save, with contracts in place of a bank.",
  );
  expect(asked).toEqual([["week", [GAME, GATE, LENDER, FEED, POOL, ROUTER]]]);

  const suggest = page.getByRole("link", { name: "Suggest it" });
  await expect(suggest).toHaveAttribute(
    "href",
    "https://github.com/soroscan-io/directory/issues/new?template=project.yml",
  );
  await expect(suggest).toHaveAttribute("target", "_blank");
  await expect(suggest).toHaveAttribute("rel", "noreferrer");

  // the whole tile leads to the project, also where its sentence stands
  await part(page, "DeFi").getByText("People swap tokens here.").click({
    force: true,
  });
  await expect(page).toHaveURL("/project/swap");
});

test("a project is not said to be unused on its first day", async ({
  page,
}) => {
  const firstCalledAt = "2026-12-26T18:00:00Z";
  await countCalls(page, (contracts) =>
    countsOf(contracts, [
      { contract: GAME, name: "play", calls: 0, before: 0, firstCalledAt },
    ]),
  );
  await page.goto("/projects?tab=apps");
  await expect(tiles(page).first()).toHaveText(
    "BlocksGameA game in which people stack blocks.Its first day is not over yet",
  );
});

test("without anybody who rises or is new there is no word about that", async ({
  page,
}) => {
  await countCalls(page, (contracts) =>
    countsOf(contracts, [
      { ...CALLED[0], before: 9000 },
      // more than twice as many, of very few
      { ...CALLED[3], calls: 5, before: 2 },
    ]),
  );
  await page.goto("/projects");
  await expect(tiles(part(page, "DeFi")).first()).toContainText("63,000");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "DeFi",
    "Stablecoins",
    "Payments",
    "Real-world assets",
    "Apps",
    "Infrastructure",
    "More",
  ]);
});

for (const [search, tab, title, about, members, columns] of [
  [
    "?tab=defi",
    "DeFi",
    "DeFi projects on Stellar",
    "Lend, borrow, swap and save, with contracts in place of a bank.",
    ["Swap", "Lender"],
    [
      "Project",
      "Tokens",
      "Contracts",
      "In use since",
      "Trend",
      "Change",
      "Calls",
    ],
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
    "What other projects build on: ways to other networks, prices from outside, tools and services.",
    ["Price Feed", "Gate"],
    ["Project", "Contracts", "In use since", "Trend", "Change", "Calls"],
  ],
  [
    "?tab=apps",
    "Apps",
    "Apps and games on Stellar",
    "Games, and apps for work, learning, art and more.",
    ["Blocks"],
    ["Project", "Contracts", "In use since", "Trend", "Change", "Calls"],
  ],
  [
    "?tab=more",
    "More",
    "More projects on Stellar",
    "Everything else that people build on Stellar.",
    ["Shelter"],
    ["Project"],
  ],
] as const) {
  test(`/projects${search} shows the group ${tab}, in tiles and in a list`, async ({
    page,
  }) => {
    const asked = await countCalls(page, ordinary);
    await page.goto(`/projects${search}`);
    await expect(
      page.getByRole("tab", { name: `${tab} ${members.length}`, exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(about, { exact: true })).toBeVisible();
    await expect(page).toHaveTitle(`${title} - Soroscan`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://soroscan.io/projects${search}`,
    );
    await expect(names(page)).toHaveText([...members]);
    const amount = members.length === 1 ? "1 project" : "2 projects";
    await expect(page.getByRole("heading", { level: 2 })).toHaveText([amount]);
    await expect(reason(page)).toHaveText("The most used first.");

    await page.getByRole("button", { name: "List" }).click();
    await expect(page.getByRole("columnheader")).toHaveText([...columns]);
    await expect(names(page)).toHaveText([...members]);

    // the next group is there at once, because all were asked for together
    await page.getByRole("tab", { name: /^All/ }).click();
    await expect(page).toHaveURL("/projects?view=list");
    await expect(names(page)).toHaveText(BY_USE);
    expect(asked).toHaveLength(1);

    // each group is a place that somebody can come back to
    await page.goBack();
    await expect(page).toHaveURL(`/projects${search}&view=list`);
    await expect(names(page)).toHaveText([...members]);
  });
}

test("a group that does not exist is all of them, and one without a project has no tab", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects?tab=nonsense");
  await expect(page.getByRole("tab", { name: /^All/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://soroscan.io/projects",
  );

  await labelWith(page, {
    ...LIST,
    projects: LIST.projects.filter(({ kind }) => kind !== "defi"),
  });
  await page.goto("/projects?tab=defi");
  await expect(page.getByRole("tab")).toHaveText([
    "All 7",
    "Stablecoins 1",
    "Payments 1",
    "Real-world assets 1",
    "Apps 1",
    "Infrastructure 2",
    "More 1",
  ]);
  await expect(page.getByRole("tab", { name: /^All/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("the way to all of a group begins at its top, and back leads to where it was", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await countCalls(page, ordinary);
  await page.goto("/projects");
  const all = part(page, "Infrastructure").getByRole("link", {
    name: "See all 2 in Infrastructure",
  });
  await all.scrollIntoViewIfNeeded();
  const top = () => page.evaluate(() => Math.round(window.scrollY));
  const before = await top();
  expect(before).toBeGreaterThan(500);

  await all.click();
  await expect(page).toHaveURL("/projects?tab=infrastructure");
  await expect(names(page)).toHaveText(["Price Feed", "Gate"]);
  await expect.poll(top).toBe(0);
  await expect(page.getByRole("tab", { name: "Infrastructure" })).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL("/projects");
  await expect(all).toBeVisible();
  await expect.poll(top).toBe(before);
});

test("a few letters find a project, by its name and by what it does", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/contracts");
  await link(page).click();
  await expect(names(page).first()).toBeVisible();
  const steps = await page.evaluate(() => window.history.length);

  await field(page).pressSequentially("le");
  await expect(names(page)).toHaveText(["Lender"]);
  await field(page).pressSequentially("nd");
  await expect(found(page)).toHaveText("1 project");
  await expect(page.locator("mark")).toHaveText(["Lend", "lend", "borrow"]);
  await expect(page.getByRole("tab")).toHaveText([
    "All 1",
    "DeFi 1",
    "Stablecoins 0",
    "Payments 0",
    "Real-world assets 0",
    "Apps 0",
    "Infrastructure 0",
    "More 0",
  ]);
  await expect(sortMenu(page)).toHaveText("Order: Best match");
  // typing is no step, so that back leaves the page
  await expect(page).toHaveURL("/projects?q=lend");
  expect(await page.evaluate(() => window.history.length)).toBe(steps);

  // the rest of what is known counts too, and says why
  await field(page).fill("eurx");
  await expect(names(page)).toHaveText(["Coin House"]);
  await expect(tiles(page)).toContainText("Token EURX");
  await field(page).fill("swap.example");
  await expect(names(page)).toHaveText(["Swap"]);
  await field(page).fill("oracle");
  await expect(names(page)).toHaveText(["Price Feed"]);
  // what people of the trade call it
  await field(page).fill("DEX");
  await expect(names(page)).toHaveText(["Swap"]);

  await field(page).press("Escape");
  await expect(field(page)).toHaveValue("");
  await expect(page).toHaveURL("/projects");
  await expect(part(page, "Rising this week")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/contracts");
});

test("enter opens the first that is found, and back finds the search as it was", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await expect(names(page).first()).toBeVisible();
  // nothing to open yet
  await field(page).press("Enter");
  await expect(page).toHaveURL("/projects");

  // before the address has the word
  await field(page).fill("wallet");
  await field(page).press("Enter");
  await expect(page).toHaveURL("/project/pocket");
  await page.goBack();
  await expect(page).toHaveURL("/projects?q=wallet");
  await expect(field(page)).toHaveValue("wallet");
  await expect(names(page)).toHaveText(["Pocket"]);

  await page.getByRole("button", { name: "Clear the search" }).click();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("");
  await expect(page).toHaveURL("/projects");
});

test("a word to try fills the field, and back empties it", async ({ page }) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  const words = page.getByText("Try", { exact: false }).getByRole("button");
  await expect(words).toHaveText([
    "swap",
    "lend",
    "interest",
    "euro",
    "wallet",
    "game",
  ]);
  await words.getByText("euro").click();
  await expect(page).toHaveURL("/projects?q=euro");
  await expect(field(page)).toHaveValue("euro");
  await expect(names(page)).toHaveText(["Coin House"]);
  await expect(words).toHaveCount(0);
  await page.goBack();
  await expect(field(page)).toHaveValue("");
  await expect(part(page, "Stablecoins")).toBeVisible();

  // each group has words of its own
  await page.getByRole("tab", { name: "Infrastructure" }).click();
  await expect(words).toHaveText(["bridge", "price", "tool"]);
  await words.getByText("bridge").click();
  await expect(page).toHaveURL("/projects?tab=infrastructure&q=bridge");
  await expect(names(page)).toHaveText(["Gate"]);
});

test("a slip of the finger still finds it, and says what was looked for", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects?q=walet");
  await expect(names(page)).toHaveText(["Pocket"]);
  await expect(found(page)).toHaveText("1 project");
  await expect(reason(page)).toHaveText(
    "For Wallet, because nothing matches what you typed.",
  );
  await expect(field(page)).toHaveValue("walet");
});

test("words that no project has together find those with some of them, and it says so", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects?q=borrow+a+euro");
  await expect(names(page)).toHaveText(["Lender", "Coin House"]);
  await expect(found(page)).toHaveText("2 projects");
  await expect(reason(page)).toHaveText(
    "They have some of these words, none has all.",
  );
  await field(page).fill("borrow tokens");
  await expect(names(page)).toHaveText(["Lender"]);
  await expect(found(page)).toHaveText("1 project");
  await expect(reason(page)).toHaveText("The best match first.");
  await field(page).fill("borrow a zebra");
  await expect(reason(page)).toHaveText(
    "It has some of these words, none has all.",
  );
});

test("an address finds the project it belongs to, or its own page", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await field(page).fill(POOL);
  await expect(names(page)).toHaveText(["Swap"]);
  await expect(tiles(page)).toContainText("Contract Swap pool");
  await field(page).fill(`EURX-${HOUSE}`);
  await expect(names(page)).toHaveText(["Coin House"]);
  await expect(tiles(page)).toContainText("Account Coin House issuer");

  const unknown = contractOf(9);
  await field(page).fill(unknown);
  await expect(
    page.getByRole("heading", {
      name: "No project in the list has this contract",
    }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "Open the page of this contract" })
    .click();
  await expect(page).toHaveURL(`/contract/${unknown}`);
});

test("what was reported carries the warning, also where it finds nothing", async ({
  page,
}) => {
  const stranger = accountOf(9);
  const report = {
    note: "Asks its visitors for their recovery phrase.",
    source: "https://github.com/soroscan-io/directory/issues/7",
  };
  await labelWith(page, {
    ...LIST,
    names: LIST.names.map((name) =>
      name.address === POOL ? { ...name, tags: ["do-not-use"] } : name,
    ),
    reports: [{ address: stranger, ...report }],
    domains: ["bad.example", "swap.example"].map((domain) => ({
      domain,
      ...report,
    })),
  });
  await countCalls(page, ordinary);
  const why = `was reported: ${report.note} Read the report`;
  for (const [text, warning, projects] of [
    ["https://www.bad.example/claim", `The website bad.example ${why}`, []],
    [stranger, `This address ${why}`, []],
    [`USDC-${stranger}`, `The issuer of this token ${why}`, []],
    [
      POOL,
      "Do not use this address. Its own project warns about it. See the proof",
      ["Swap"],
    ],
    ["app.swap.example", `The website swap.example ${why}`, ["Swap"]],
  ] as const) {
    await page.goto(`/projects?q=${encodeURIComponent(text)}`);
    await expect(page.getByRole("status").first()).toHaveText(warning);
    await expect(names(page)).toHaveText([...projects]);
  }
  await expect(tiles(page)).toContainText(
    "Website Reported website: swap.example",
  );

  await field(page).fill("swap");
  await expect(found(page)).toHaveText("1 project");
  await field(page).fill("alice*bad.example");
  await expect(page.getByRole("status").first()).toHaveText(
    `The website bad.example ${why}`,
  );
  await expect(
    page.getByRole("link", { name: "Read the report" }),
  ).toHaveAttribute("href", report.source);
});

test("what came of a choice is read out, and the start is not", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await expect(names(page).first()).toBeVisible();
  await expect(said(page)).toBeEmpty();
  // a region that comes with its words stays silent in most screen readers
  await said(page).evaluate((region) => region.setAttribute("data-kept", ""));
  await field(page).fill("swap");
  await expect(said(page)).toHaveText("1 project. The best match first.");
  await expect(said(page)).toHaveAttribute("data-kept");
  await field(page).fill("zebra");
  await expect(said(page)).toHaveText("No project matches.");
  await field(page).fill("");
  await expect(said(page)).toBeEmpty();
  await expect(said(page)).toHaveAttribute("data-kept");
});

test("where nothing is left the page says what is in the way", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects?q=zebra");
  await expect(
    page.getByRole("heading", { name: "No project matches" }),
  ).toBeVisible();
  await expect(found(page)).toHaveText("No project matches");
  await expect(page.getByRole("link", { name: "Suggest it" })).toBeVisible();
  await page.getByRole("button", { name: "Clear the search" }).last().click();
  await expect(part(page, "Rising this week")).toBeVisible();

  await page.goto("/projects?tab=defi&q=wallet");
  await expect(
    page.getByRole("heading", { name: "Nothing in DeFi matches" }),
  ).toBeVisible();
  await expect(
    page.getByText("In other groups there is 1 project."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Look in all groups" }).click();
  await expect(page).toHaveURL("/projects?q=wallet");
  await expect(names(page)).toHaveText(["Pocket"]);

  await page.goto("/projects?q=wallet&only=token&only=open-source");
  await expect(
    page.getByRole("heading", {
      name: "Nothing matches with these filters",
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Without them there is 1 project."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Turn the filters off" }).click();
  await expect(page).toHaveURL("/projects?q=wallet");
  await expect(names(page)).toHaveText(["Pocket"]);
});

test("a secret that is pasted is gone at once, and nothing keeps it", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects?q=swap");
  await expect(names(page)).toHaveText(["Swap"]);
  await field(page).fill(SECRET);
  await expect(page.getByRole("alert")).toContainText("This is a secret key");
  await expect(field(page)).toHaveValue("");
  await page.clock.runFor(1000);
  expect(await page.content()).not.toContain(SECRET);
  expect(page.url()).not.toContain(SECRET);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage })),
  ).not.toContain(SECRET);

  await field(page).fill("swap");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(names(page)).toHaveText(["Swap"]);
});

test("filters keep to what somebody wants, and say how many they leave", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await expect(names(page).first()).toBeVisible();
  await filterMenu(page).click();
  const boxes = page.getByRole("menuitemcheckbox");
  await expect(boxes).toHaveText([
    "Called this week4",
    "Has a token3",
    "Open source2",
    "Funded by SCF0",
  ]);
  await boxes.nth(1).click();
  await expect(names(page)).toHaveText(["Swap", "Alpha Fund", "Coin House"]);
  await expect(reason(page)).toHaveText(
    "The most used first. Only those with a token.",
  );
  await expect(page).toHaveURL("/projects?only=token");
  // the menu stays, for the next one and for another thought
  await expect(boxes).toHaveText([
    "Called this week1",
    "Has a token3",
    "Open source1",
    "Funded by SCF0",
  ]);
  await boxes.nth(0).click();
  await expect(names(page)).toHaveText(["Swap"]);
  await expect(page).toHaveURL("/projects?only=called&only=token");
  await page.keyboard.press("Escape");
  await expect(boxes).toHaveCount(0);
  await expect(filterMenu(page)).toHaveText("Show only: Filter2");
  await expect(page.getByRole("tab").first()).toHaveText("All 1");

  await page.goBack();
  await expect(names(page)).toHaveText(["Swap", "Alpha Fund", "Coin House"]);
  await page.goBack();
  await expect(part(page, "Rising this week")).toBeVisible();

  // somebody who gets the link sees the same
  await page.goto("/projects?tab=infrastructure&only=open-source&q=network");
  await expect(names(page)).toHaveText(["Gate"]);
  await filterMenu(page).click();
  await expect(boxes.nth(2)).toHaveAttribute("aria-checked", "true");
});

const award = (program: string, round: string) => ({
  program,
  round,
  source: "https://communityfund.example/project/library",
});
/** Those that are known only because somebody paid for them. */
const FUNDED = [
  {
    id: "library",
    name: "Library",
    kind: "tool",
    about: "Code to build apps with.",
    funding: [award("scf-build", "#44")],
  },
  {
    id: "almanac",
    name: "Almanac",
    kind: "app",
    about: "People looked up dates here.",
    gone: true,
    funding: [award("scf-legacy", "#3"), award("scf-legacy", "#8")],
  },
];

test("a project without a known address is there, behind those that have one", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await labelWith(page, { ...LIST, projects: [...FUNDED, ...LIST.projects] });
  await page.goto("/projects");
  await expect(tiles(part(page, "Infrastructure")).last()).toHaveText(
    "LibraryToolCode to build apps with.Funded by SCF in round #44",
  );
  await expect(tiles(part(page, "Apps"))).toHaveText([
    "BlocksGameA game in which people stack blocks.Not called directly this week",
    "AlmanacAppNo longer onlinePeople looked up dates here.Funded by SCF 2 times",
  ]);

  await filterMenu(page).click();
  await page.getByRole("menuitemcheckbox", { name: "Funded by SCF 2" }).click();
  await expect(names(page)).toHaveText(["Library", "Almanac"]);
  await expect(reason(page)).toHaveText(
    "The most used first. Only those funded by the Stellar Community Fund.",
  );
  await expect(page).toHaveURL("/projects?only=funded");

  await page.goto("/projects?q=scf&view=list");
  await expect(rows(page).last()).toContainText(
    "Funded by Stellar Community Fund",
  );
  await expect(names(page)).toHaveCount(2);
});

test("the menu and the heads of the list put projects in the same order", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await expect(names(page).first()).toBeVisible();
  await sortMenu(page).click();
  const orders = page.getByRole("menuitemradio");
  // nothing fits best as long as nobody looks for anything
  await expect(orders).toHaveText([
    "Most used",
    "Most money kept",
    "Rising",
    "Newest",
    "Name",
  ]);
  await orders.getByText("Newest").click();
  await expect(page).toHaveURL("/projects?sort=newest");
  const newest = ["Lender", "Price Feed", "Swap", "Gate", ...BY_USE.slice(4)];
  await expect(names(page)).toHaveText(newest);
  await expect(reason(page)).toHaveText("The newest first.");
  await expect(tiles(page).first()).toContainText("since Dec 23");
  await expect(tiles(page).nth(2)).toContainText("since Jul 2024");

  await page.getByRole("button", { name: "List" }).click();
  await expect(names(page)).toHaveText(newest);
  const head = (name: string) =>
    page.getByRole("columnheader", { name, exact: true });
  await expect(head("In use since")).toHaveAttribute("aria-sort", "descending");
  for (const [name, sort, label, first] of [
    ["Project", "name", "Name", BY_NAME],
    [
      "Change",
      "rising",
      "Rising",
      ["Swap", "Price Feed", "Gate", "Lender", ...BY_USE.slice(4)],
    ],
    ["Calls", undefined, "Most used", BY_USE],
  ] as const) {
    await head(name).getByRole("button").click();
    await expect(names(page)).toHaveText([...first]);
    await expect(head(name)).toHaveAttribute(
      "aria-sort",
      name === "Project" ? "ascending" : "descending",
    );
    await expect(page.locator("th[aria-sort]")).toHaveCount(1);
    await expect(sortMenu(page)).toHaveText(`Order: ${label}`);
    await expect(page).toHaveURL(
      `/projects?${sort === undefined ? "" : `sort=${sort}&`}view=list`,
    );
  }
  await page.goBack();
  await expect(sortMenu(page)).toHaveText("Order: Rising");

  // an order that somebody chose stays while they look for something
  await field(page).fill("tokens");
  await expect(names(page)).toHaveText([
    "Swap",
    "Gate",
    "Lender",
    "Coin House",
    "Pocket",
  ]);
  await sortMenu(page).click();
  await orders.getByText("Best match").click();
  await expect(page).toHaveURL("/projects?q=tokens&view=list");
});

test("a menu gives the focus back, and marks it only for a keyboard", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await expect(names(page).first()).toBeVisible();
  const ring = /\b3px\b/;
  const order = (name: string) => page.getByRole("menuitemradio", { name });
  await sortMenu(page).click();
  await order("Rising").click();
  await expect(sortMenu(page)).toHaveText("Order: Rising");
  await expect(sortMenu(page)).toBeFocused();
  await expect(sortMenu(page)).not.toHaveCSS("box-shadow", ring);

  await page.keyboard.press("Enter");
  await expect(order("Most used")).toBeFocused();
  await page.keyboard.press("End");
  await expect(order("Name")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(order("Newest")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sortMenu(page)).toHaveText("Order: Newest");
  await expect(sortMenu(page)).toBeFocused();
  await expect(sortMenu(page)).toHaveCSS("box-shadow", ring);
});

test("whatever somebody chose, the title stands beside the tiles as at the start", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  const placesOf = async () => {
    await expect(tiles(page).first()).toContainText("this week");
    const title = await page.getByRole("heading", { level: 2 }).first();
    const [at, tile] = await Promise.all([
      title.boundingBox(),
      tiles(page).first().boundingBox(),
    ]);
    return { title: at!.x, tile: tile!.x, below: Math.round(at!.y - tile!.y) };
  };
  await page.goto("/projects");
  const start = await placesOf();
  expect(start.tile).toBeGreaterThan(start.title + 200);
  expect(Math.abs(start.below)).toBeLessThan(8);
  for (const search of [
    "?tab=defi",
    "?q=swap",
    "?sort=rising",
    "?only=token",
  ]) {
    await page.goto(`/projects${search}`);
    expect(await placesOf()).toEqual(start);
  }
});

const MANY = Array.from({ length: 40 }, (_, index) => index);
const MANY_LOGOS = {
  names: MANY.map((index) =>
    known(accountOf(100 + index), `Account ${index}`, `p${index}`),
  ),
  projects: MANY.map((index) => ({
    id: `p${index}`,
    name: `Project ${index}`,
    kind: "defi",
    about: "People swap tokens here.",
    logo: LOGO.replace("logo.png", `p${index}.png`),
  })),
};

/** The logos behind the title, in the order of their places. */
const wall = (page: Page) =>
  page
    .locator('main [aria-hidden="true"] .grid > span > span:last-child img')
    .evaluateAll((logos) =>
      logos.map((logo) => logo.getAttribute("src")!.split("/").at(-1)!),
    );

test("the logos behind the title take turns, and all of them get one", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await labelWith(page, MANY_LOGOS);
  await page.goto("/projects");
  await expect.poll(async () => (await wall(page)).length).toBe(28);
  await page.clock.pauseAt(new Date("2026-12-26T20:00:00Z"));
  let shown = await wall(page);
  const seen = new Set(shown);
  for (let turn = 0; turn < 12; turn += 1) {
    await page.clock.runFor(1600);
    const next = await wall(page);
    const came = next.filter((logo, place) => logo !== shown[place]);
    expect(came).toHaveLength(1);
    expect(shown).not.toContain(came[0]);
    seen.add(came[0]);
    shown = next;
  }
  expect(seen.size).toBe(40);

  // nobody wants to look at that while they type
  await field(page).focus();
  await page.clock.runFor(16_000);
  expect(await wall(page)).toEqual(shown);
  await field(page).blur();
  await page.clock.runFor(1600);
  expect(await wall(page)).not.toEqual(shown);

  await page.clock.resume();
  await page.reload();
  await expect.poll(async () => (await wall(page)).length).toBe(28);
  expect(await wall(page)).not.toEqual(shown);
});

test("the logos behind the title stay for whoever wants less motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await countCalls(page, ordinary);
  await labelWith(page, MANY_LOGOS);
  await page.goto("/projects");
  await expect.poll(async () => (await wall(page)).length).toBe(28);
  const shown = await wall(page);
  await page.clock.runFor(16_000);
  expect(await wall(page)).toEqual(shown);
});

test("the list says the same of each project in columns", async ({ page }) => {
  await countCalls(page, ordinary);
  await page.goto("/projects?view=list");
  for (const [index, name] of [
    "Swap DeFi People swap tokens here. SWP 2 Jul 2024 +50% 69,300",
    "Lender DeFi People lend and borrow tokens here. - 1 Dec 2026 New 31,500",
    "Price Feed Oracle Brings prices from outside. - 1 Nov 2026 +33% 2,800",
    "Gate Bridge Moves tokens to other networks. - 1 Jul 2024 -50% 2,100",
    "Alpha Fund Real-world assets Shares of a fund that holds bonds. ALPHA BETA GAMMA 2 more - - - - -",
    "Blocks Game A game in which people stack blocks. - 1 - - 0",
    "Coin House Stablecoin Issues a token worth one euro. EURX - - - - -",
    "Pocket Wallet A wallet to hold and send tokens. - - - - - -",
    "Shelter Insurance People insure what they hold here. - - - - - -",
  ].entries()) {
    await expect(rows(page).nth(index)).toHaveAccessibleName(name);
  }
  await expect(rows(page)).toHaveCount(9);
  await names(page).first().click();
  await expect(page).toHaveURL("/project/swap");
});

test("the way somebody looks at them is kept for the next time", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  const view = (name: string) => page.getByRole("button", { name });
  await expect(view("Tiles")).toHaveAttribute("aria-pressed", "true");
  const steps = await page.evaluate(() => window.history.length);
  await view("List").click();
  await expect(view("List")).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL("/projects?view=list");
  await expect(rows(page)).toHaveCount(9);
  // another look at the same is no step
  expect(await page.evaluate(() => window.history.length)).toBe(steps);

  await page.goto("/projects?tab=defi");
  await expect(rows(page)).toHaveCount(2);
  await view("Tiles").click();
  await expect(page).toHaveURL("/projects?tab=defi");
  await expect(tiles(page)).toHaveCount(2);
  await page.goto("/projects");
  await expect(part(page, "DeFi")).toBeVisible();
});

for (const [problem, broken] of [
  ["no answer", { status: 503, json: { error: "try again later" } }],
  [
    "an answer with a hole in it",
    { json: { ...ordinary([ROUTER]), contracts: [{ contract: ROUTER }] } },
  ],
] as const) {
  test(`${problem} about the calls leaves the projects, by name and without them`, async ({
    page,
  }) => {
    let isBroken = true;
    let asked = 0;
    await countCalls(page, ordinary);
    await page.route(COUNTS, (route) => {
      asked += 1;
      return isBroken ? route.fulfill(broken) : route.fallback();
    });
    await page.goto("/projects?sort=rising&only=called&view=list");
    await expect(
      page.getByText("Could not load how often they are used."),
    ).toBeVisible();
    await expect(names(page)).toHaveText(BY_NAME);
    await expect(page.getByRole("columnheader")).toHaveText([
      "Project",
      "Tokens",
      "Contracts",
    ]);
    // whatever nobody can know now cannot be chosen
    await expect(sortMenu(page)).toHaveText("Order: Name");
    await sortMenu(page).click();
    for (const name of ["Most used", "Rising", "Newest"]) {
      await expect(page.getByRole("menuitemradio", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    await page.keyboard.press("Escape");
    await filterMenu(page).click();
    const called = page.getByRole("menuitemcheckbox", {
      name: "Called this week",
    });
    await expect(called).toHaveAttribute("aria-disabled", "true");
    // no number, since none would be true
    await expect(called).toHaveText("Called this week");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Tiles" }).click();
    await expect(tiles(page).first()).toHaveText(
      "Alpha FundReal-world assetsShares of a fund that holds bonds.ALPHABETAGAMMA2 more",
    );
    await expect(tiles(page).nth(3)).toHaveText(
      "GateBridgeMoves tokens to other networks.",
    );
    await expect(page.locator('main [data-slot="skeleton"]')).toHaveCount(0);

    // a server in trouble is not asked twice before somebody wants it, and
    // then what was chosen counts again
    expect(asked).toBe(1);
    isBroken = false;
    await page.getByRole("button", { name: "Try again now" }).click();
    await page.clock.runFor(5000);
    await expect(names(page)).toHaveText([
      "Swap",
      "Price Feed",
      "Gate",
      "Lender",
    ]);
    await expect(sortMenu(page)).toHaveText("Order: Rising");
  });
}

test("without the calls the first look at them still has every group", async ({
  page,
}) => {
  await page.route(COUNTS, (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/projects");
  await expect(
    page.getByText("Could not load how often they are used."),
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "DeFi",
    "Stablecoins",
    "Payments",
    "Real-world assets",
    "Apps",
    "Infrastructure",
    "More",
  ]);
  await expect(tiles(part(page, "Infrastructure"))).toHaveText([
    "GateBridgeMoves tokens to other networks.",
    "Price FeedOracleBrings prices from outside.",
  ]);
});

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
  await expect(names(page)).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(field(page)).toHaveCount(0);
  expect(asked).toEqual([]);

  isBroken = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await page.clock.runFor(5000);
  await expect(part(page, "DeFi")).toBeVisible();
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
  for (const view of ["tiles", "list"]) {
    test(`nothing moves in the ${view} at ${width}px when the numbers arrive`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      // the numbers glide into their places otherwise
      await page.emulateMedia({ reducedMotion: "reduce" });
      const [isCounted, count] = wait();
      await countCalls(page, async (contracts) => {
        await isCounted;
        return countsOf(
          contracts,
          [GAME, GATE, LENDER, FEED].map((contract) => ({
            contract,
            name: "transfer",
            calls: 123_456,
            before: 1000,
            firstCalledAt: LONG_AGO,
          })),
        );
      });
      await page.goto(`/projects?sort=name&view=${view}`);
      await expect(names(page)).toHaveText(BY_NAME);
      // words get another width with it
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const all = "h1, [role=tab], input, th, tr, li, a";
      const before = await places(page, all);
      count();
      await expect(page.getByText("864,192").first()).toBeVisible();
      expect(await places(page, all)).toEqual(before);
    });
  }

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
    await page.goto("/projects");
    await expect(page.getByRole("tab")).toHaveCount(8);
    // what is typed meanwhile is looked for once there is something
    await expect(field(page)).toBeEditable();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const outline = async () => {
      const all = "h1, [role=tab], input, main button, h2";
      // the titles of the groups follow the tiles above them
      return (await places(page, all)).slice(0, 1 + 8 + 1 + 4 + 6 + 1);
    };
    const before = await outline();
    list();
    await expect(tiles(part(page, "DeFi"))).toHaveCount(2);
    await expect(tiles(part(page, "DeFi")).first()).toContainText("69,300");
    expect(await outline()).toEqual(before);
  });
}

for (const width of [320, 390, 768, 1280]) {
  for (const view of ["tiles", "list"]) {
    test(`the ${view} fit a screen of ${width}px, whatever is in the list`, async ({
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
      const [fund] = LIST.projects;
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
          {
            ...fund,
            name: "W".repeat(60),
            about: "W".repeat(200),
            tokens: ["WWWWWWWWWWWW", "MMMMMMMMMMMM", "ABCDEFGHIJKL", "A"].map(
              (code) => `${code}-${FUND}`,
            ),
          },
        ],
      });
      for (const path of [
        `/projects?view=${view}`,
        `/projects?view=${view}&sort=rising&only=token`,
      ]) {
        await page.goto(path);
        await expect(page.getByText("13,143,032").first()).toBeVisible();
        for (const part of await page
          .locator("main")
          .locator("[role=tab], input, button:visible, a:visible")
          .all()) {
          await part.scrollIntoViewIfNeeded();
          await expect(part).toBeInViewport({ ratio: 0.9 });
        }
        expect(await sideways(page)).toEqual([]);
      }
    });
  }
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
  for (const view of ["tiles", "list"]) {
    // marks go around parts of it
    await page.goto(`/projects?q=swap&view=${view}`);
    await expect(names(page)).toHaveText(["Swap\uFFFD<b>"]);
    const one = page.locator("main ul > li, main tbody tr");
    await expect(one).toContainText("<i>new");
    await expect(one).toContainText("Swap <img src=x>\uFFFD and swap");
    await expect(one).toContainText("69,300");
    await expect(one.locator("[src=x], b, i")).toHaveCount(0);
  }
  await names(page).first().click();
  await expect(page).toHaveTitle("Swap\uFFFD<b> on Stellar - Soroscan");
  await expect(page.getByRole("link", { name: "swap.example" })).toHaveCount(1);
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
      all
        .map((logo) => {
          const { naturalWidth, clientWidth, clientHeight } =
            logo as HTMLImageElement;
          return naturalWidth > 0 && clientWidth === clientHeight
            ? clientWidth
            : 0;
        })
        .sort((a, b) => a - b),
    );
  // behind the title, and in the tiles of those that rise and of its group
  await page.goto("/projects");
  await expect.poll(widths).toEqual([44, 48, 48]);
  await page.goto("/projects?view=list");
  // the smallest one is its token, which has no picture of its own
  await expect.poll(widths).toEqual([20, 32, 44]);
  // square, so that none of the drawing is cut off, and no token is like it
  await expect(rows(page).locator(logos).first()).toHaveCSS(
    "border-radius",
    "22%",
  );
  await names(page).getByText("Swap").click();
  await expect(page).toHaveURL("/project/swap");
  // the largest one lies behind the title
  await expect.poll(widths).toEqual([20, 80, 256]);

  await page.goto(`/contract/${ROUTER}`);
  await expect(
    page.getByRole("link", { name: "Swap", exact: true }).locator(logos),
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
  await names(page).getByText("Swap").first().click();
  await expect(page).toHaveURL("/project/swap");
  await expect(link(page)).not.toHaveAttribute("aria-current");
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(link(page)).toBeInViewport({ ratio: 1 });
  expect(await sideways(page)).toEqual([]);
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(link(page)).toBeHidden();
});

test("a keyboard goes from the groups over the tools to each project", async ({
  page,
}) => {
  await countCalls(page, ordinary);
  await page.goto("/projects");
  await expect(names(page).first()).toHaveText("Swap");
  const tabs = page.getByRole("tab");
  await tabs.first().focus();
  // each tab that opens is a step for the way back, and passing one is none
  for (const [key, index] of [
    ["ArrowRight", 1],
    ["ArrowRight", 2],
    ["ArrowLeft", 1],
  ] as const) {
    await page.keyboard.press(key);
    await expect(tabs.nth(index)).toBeFocused();
  }
  await expect(page).toHaveURL("/projects");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/projects?tab=defi");
  await expect(names(page)).toHaveText(["Swap", "Lender"]);
  for (const stop of [
    field(page),
    sortMenu(page),
    filterMenu(page),
    page.getByRole("button", { name: "Tiles" }),
    page.getByRole("button", { name: "List" }),
    page.getByRole("button", { name: "swap" }),
    page.getByRole("button", { name: "lend" }),
    page.getByRole("button", { name: "interest" }),
    names(page).getByText("Swap"),
    names(page).getByText("Lender"),
    page.getByRole("link", { name: "Suggest it" }),
  ]) {
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(
        page.locator(":focus").and(stop.or(stop.locator(".."))),
      ).toBeVisible({ timeout: 100 });
    }).toPass({ timeout: 5000 });
  }

  // a menu gives the focus back to its button
  await filterMenu(page).press("Enter");
  const boxes = page.getByRole("menuitemcheckbox");
  await expect(boxes.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(boxes.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(names(page)).toHaveText(["Swap"]);
  await page.keyboard.press("Escape");
  await expect(filterMenu(page)).toBeFocused();
});

test.describe("on a phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("the enter key puts the keyboard away, and shows what is found", async ({
    page,
  }) => {
    await countCalls(page, ordinary);
    await page.goto("/projects");
    await expect(names(page).first()).toBeInViewport();
    await field(page).fill("wallet");
    await field(page).press("Enter");
    await expect(field(page)).not.toBeFocused();
    await expect(names(page)).toHaveText(["Pocket"]);
    await expect(page).toHaveURL("/projects?q=wallet");
  });

  test("a list says what its order is about", async ({ page }) => {
    await countCalls(page, ordinary);
    for (const [sort, first] of [
      ["used", /2 contracts69,300 calls$/],
      ["rising", /\+50%69,300 calls$/],
      ["newest", /since Dec 202631,500 calls$/],
    ] as const) {
      await page.goto(`/projects?view=list&sort=${sort}`);
      await expect
        .poll(() =>
          rows(page)
            .first()
            .evaluate((row) =>
              (row as HTMLElement).innerText.replace(/\s*\n\s*/g, ""),
            ),
        )
        .toMatch(first);
    }
  });
});
