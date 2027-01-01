import { expect, test, type Page } from "@playwright/test";
import { Asset, Networks, StrKey } from "@stellar/stellar-sdk/base";
import * as xdr from "@stellar/stellar-sdk/xdr";
import {
  builtIn,
  instance,
  ownCode,
  pair,
  string,
  symbol,
} from "../src/lib/ledger-entry.fixture";
import {
  accountOf,
  blockLiveHosts,
  contractOf,
  countCalls,
  countsOf,
  INDEXER,
  keepInLedger,
  labelWith,
  places,
  sideways,
  wait,
} from "./hermetic";

const ISSUER = accountOf(1);
const [VAULT, MARKET, LENDER, POOL, PLACE, OTHER] = [
  31, 32, 33, 34, 35, 36,
].map(contractOf);
const VAULTS = Array.from({ length: 12 }, (_, index) => contractOf(50 + index));
const ALL = [VAULT, MARKET, LENDER, POOL, PLACE, OTHER, ...VAULTS];

const tokenContract = (code: string) =>
  new Asset(code, ISSUER).contractId(Networks.PUBLIC);
const [BEET, CORN] = ["BEET", "CORN"].map(tokenContract);

/** The contract that the network gives a token. */
const given = (code: string) =>
  instance(tokenContract(code), builtIn(), [
    pair(
      symbol("METADATA"),
      xdr.ScVal.scvMap([
        pair(symbol("decimal"), xdr.ScVal.scvU32(7)),
        pair(symbol("name"), string(`${code}:${ISSUER}`)),
        pair(symbol("symbol"), string(code)),
      ]),
    ),
  ]);
const USDC = new Asset(
  "USDC",
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
);
const LEDGER = [
  ...ALL.map((contract) => instance(contract, ownCode())),
  given("BEET"),
  given("CORN"),
];

const NOW = Date.parse("2026-12-26T19:20:00Z");
const daysAgo = (days: number) =>
  new Date(NOW - days * 24 * 3_600_000).toISOString();

const vaultOf = (total: string, shares: string, more: object = {}) => ({
  kind: "vault",
  vault: {
    asset: BEET,
    total,
    shares,
    share_decimals: 7,
    strategy: null,
    parts: [],
    idle: null,
    ...more,
  },
});
const marketOf = (vault: string) => ({
  kind: "market",
  market: {
    asset: BEET,
    vault,
    long: "19613000000",
    short: "39489700000",
    long_margin: "3000000000",
    short_margin: "4000000000",
    status: 0,
  },
});
const LENDING = {
  kind: "lending",
  lending: {
    reserves: [
      { asset: BEET, supplied: "492873400000", borrowed: "334864600000" },
      { asset: CORN, supplied: "10000000", borrowed: "0" },
    ],
  },
};
const SWAPS = {
  kind: "pool",
  pool: {
    tokens: [
      { asset: BEET, amount: "72582013200000" },
      { asset: CORN, amount: "70" },
    ],
  },
};
const TRADED = vaultOf("320452703201", "327000000000", { strategy: MARKET });

/** Contracts that are not on the list, and the one there that names each. */
type Brought = Record<string, { of: string; name?: string; open?: boolean }>;

const isWanted = (contract: string, wanted: string[], brought: Brought) =>
  wanted.includes(contract) || wanted.includes(brought[contract]?.of);

interface Reading {
  days: number;
  said: object;
}

/** Lets the index know what some contracts say now, and said before. */
async function tellFigures(
  page: Page,
  now: Record<string, object>,
  before: Record<string, Reading[]> = {},
  brought: Brought = {},
): Promise<string[]> {
  const asked: string[] = [];
  const figuresOf = (contract: string, days: number, said: object) => ({
    contract,
    taken_at: daysAgo(days),
    ledger: 1000,
    ...brought[contract],
    ...said,
  });
  await page.route(/\/contracts\/[^/]*\/?figures\?/, (route) => {
    const { pathname, search, searchParams } = new URL(route.request().url());
    asked.push(pathname + search);
    const wanted = searchParams.get("contracts")?.split(",");
    const contract = pathname.split("/")[2];
    const figures =
      wanted === undefined
        ? [
            ...(before[contract] ?? []),
            { days: 0.01, said: now[contract] },
          ].map(({ days, said }) => figuresOf(contract, days, said))
        : Object.keys(now)
            .filter((one) => isWanted(one, wanted, brought))
            .map((one) => figuresOf(one, 0.01, now[one]));
    return route.fulfill({ json: { figures } });
  });
  return asked;
}

interface Worth {
  contract: string;
  asset?: string;
  amount?: string;
  /** missing without a price */
  usd?: string;
  inside?: string;
  unproven?: boolean;
}

/** Lets the index know what contracts were worth, by how long ago that was. */
async function tellValue(
  page: Page,
  days: Record<number, Worth[]>,
  brought: Brought = {},
) {
  const asked: string[] = [];
  await page.route(/\/contracts\/value/, (route) => {
    const { search, searchParams } = new URL(route.request().url());
    asked.push(search);
    const wanted = searchParams.get("contracts")?.split(",");
    const period = Number(searchParams.get("days") ?? 0.5);
    const values = Object.entries(days)
      .map(([ago, all]) => ({ ago: Number(ago), all }))
      .filter(({ ago }) => ago < period)
      .toSorted((a, b) => b.ago - a.ago)
      .map(({ ago, all }) => {
        const own = all
          .filter(
            ({ contract }) =>
              wanted === undefined || isWanted(contract, wanted, brought),
          )
          .map((one) => ({ ...one, ...brought[one.contract] }));
        return {
          at: daysAgo(ago),
          parts: own.filter(({ usd }) => usd !== undefined),
          unpriced: own
            .filter(({ usd }) => usd === undefined)
            .map(({ asset = null, ...one }) => ({ ...one, asset })),
        };
      });
    return route.fulfill({ json: { values } });
  });
  return asked;
}
const worth = (
  contract: string,
  asset: string,
  amount: string,
  usd?: string,
): Worth => ({ contract, asset, amount, usd });

const named = (address: string, name: string, tag?: string) => ({
  address,
  name,
  kind: "protocol",
  source: "https://farm.example",
  project: "farm",
  tags: tag && [tag],
});

async function listFarm(page: Page, contracts: [string, string, string?][]) {
  await labelWith(page, {
    names: contracts.map((contract) => named(...contract)),
    projects: [
      { id: "farm", name: "Farm", kind: "defi", about: "People save here." },
    ],
  });
}

const panel = (page: Page, title: string) =>
  page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name: title, exact: true }),
  });
const overTime = (page: Page) => panel(page, "Value over time");
const deposits = (page: Page) => panel(page, "Deposits");
const lines = (page: Page) => page.getByRole("slider");
const stat = (page: Page, label: string) =>
  page.locator("dl > div", {
    has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }),
  });
const rows = (page: Page, title: string) =>
  panel(page, title).locator("tbody").getByRole("row");

const LOSING: Reading[] = [
  { days: 20, said: vaultOf("200000000000", "200000000000") },
  { days: 10, said: vaultOf("303000000000", "300000000000") },
];

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await page.clock.install({ time: new Date(NOW) });
  await listFarm(page, [
    [VAULT, "Farm vault", "vault"],
    [MARKET, "Farm market", "market"],
  ]);
  await page.route(INDEXER, (route) =>
    route.fulfill({ status: 404, json: { error: "nothing" } }),
  );
  await countCalls(page, (contracts, period) =>
    countsOf(contracts, [], period),
  );
  await keepInLedger(page, LEDGER);
});

const VAULT_WORTH = {
  20: [worth(VAULT, BEET, "200000000000", "10000")],
  10: [worth(VAULT, BEET, "303000000000", "15150")],
  0.01: [worth(VAULT, BEET, "320452703201", "16022.6351600")],
};

test("a vault says what is in it, and what became of a deposit", async ({
  page,
}) => {
  const asked = await tellFigures(
    page,
    { [VAULT]: TRADED, [MARKET]: marketOf(VAULT) },
    { [VAULT]: LOSING },
  );
  const valued = await tellValue(page, VAULT_WORTH);
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("about $16K");
  await expect(deposits(page)).toContainText("32,045.27");
  await expect(deposits(page)).toContainText("+60%since Dec 6");
  // the vault does not tell what it owes to the traders of its market
  await expect(deposits(page)).toContainText("Result before traders are paid");
  await expect(deposits(page)).toContainText(
    "-2%value of one share since Dec 6",
  );
  await expect(deposits(page)).toContainText(
    "What traders have won and not been paid yet is not counted here.",
  );
  await expect(deposits(page)).toContainText(
    "Depositors gain when the traders of this market lose, and lose when the traders win.",
  );

  const [total, result] = [lines(page).first(), lines(page).last()];
  await total.press("Home");
  await expect(total).toHaveAttribute("aria-valuetext", /^about \$10K, Dec 6/);
  await result.press("ArrowLeft");
  await expect(result).toHaveAttribute("aria-valuetext", /^\+1%, Dec 16/);

  await page.getByRole("button", { name: "1y" }).click();
  await expect
    .poll(() => asked)
    .toContain(`/contracts/${VAULT}/figures?days=365`);
  await expect.poll(() => valued).toContain(`?contracts=${VAULT}&days=365`);
});

test("a vault that tells what it owes to traders has a result after that", async ({
  page,
}) => {
  const owing = (total: string, owed: string) =>
    vaultOf(total, "300000000000", { strategy: MARKET, owed_to_traders: owed });
  await tellFigures(
    page,
    { [VAULT]: owing("303000000000", "6000000000"), [MARKET]: marketOf(VAULT) },
    {
      [VAULT]: [
        ...LOSING,
        { days: 5, said: owing("299000000000", "-1000000000") },
      ],
    },
  );
  await page.goto(`/contract/${VAULT}`);
  // only the readings that tell it: 297 of 300, though 303 are in the vault
  await expect(deposits(page)).toContainText("Result for depositors");
  await expect(deposits(page)).toContainText(
    "-1%value of one share since Dec 21",
  );
  await expect(page.getByText("is not counted here")).toHaveCount(0);
  await expect(lines(page).last()).toHaveAttribute("aria-valuemax", "1");
});

test("without knowing whom a vault stands against there is no result", async ({
  page,
}) => {
  await tellFigures(page, { [VAULT]: TRADED }, { [VAULT]: LOSING });
  await page.route(`**/contracts/figures?contracts=${MARKET}`, (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText(
    "Could not load how depositors did.",
  );
  await expect(deposits(page)).toContainText("32,045.27");
  await expect(deposits(page)).not.toContainText("-2%");
});

test("a strategy that does not name the vault is no reason to say who wins", async ({
  page,
}) => {
  await tellFigures(page, { [VAULT]: TRADED, [MARKET]: marketOf(OTHER) });
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("Works withFarm market");
  await expect(page.getByText("Depositors gain")).toHaveCount(0);
});

test("a vault shows where it placed what it keeps", async ({ page }) => {
  await tellFigures(page, {
    [VAULT]: vaultOf("1000000000", "1000000000", {
      idle: "100000000",
      parts: [
        { contract: OTHER, name: "Small", amount: "7", paused: true },
        { contract: PLACE, name: "Large", amount: "899999993", paused: false },
        { contract: LENDER, name: "None", amount: "0", paused: false },
      ],
    }),
  });
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page).getByRole("listitem")).toHaveText([
    /^Large89\.99.*90% of it$/,
    /^Small0\.0000007.*<1% of it, paused$/,
  ]);
  await expect(deposits(page)).toContainText("Kept in the vault itself10");
  await expect(deposits(page)).toContainText(
    "1 other place it can use has nothing of it now.",
  );
});

test("without anything to compare there is no result and no line", async ({
  page,
}) => {
  await tellFigures(page, { [VAULT]: vaultOf("1000000000", "1000000000") });
  await tellValue(page, { 0.01: [worth(VAULT, BEET, "1000000000", "50")] });
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("about $50");
  await expect(deposits(page)).toContainText("read only once so far");
  await expect(lines(page)).toHaveCount(0);

  await tellFigures(page, { [VAULT]: vaultOf("1", "0") }, { [VAULT]: LOSING });
  await page.reload();
  await expect(deposits(page)).toContainText("0.0000001");
  await expect(deposits(page)).toContainText("-nobody has a share in it now");
});

test("a vault that names no token says so", async ({ page }) => {
  await tellFigures(page, {
    [VAULT]: vaultOf("27272730000002", "20688341024090", { asset: null }),
  });
  await tellValue(page, { 0.01: [{ contract: VAULT }] });
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("27.3 trillion smallest units");
  await expect(deposits(page)).toContainText("It does not say of which token.");
  await deposits(page).getByText("How this is counted").click();
  await expect(deposits(page)).toContainText(
    "because the contract does not say which token it keeps",
  );
});

test("lending, a pool and a market each show what they keep", async ({
  page,
}) => {
  await tellFigures(page, {
    [LENDER]: LENDING,
    [POOL]: SWAPS,
    [MARKET]: marketOf(VAULT),
    [VAULT]: TRADED,
  });
  await tellValue(page, {
    0.01: [
      worth(LENDER, BEET, "158008800000", "7900.44"),
      worth(LENDER, CORN, "10000000", "2"),
      worth(POOL, BEET, "72582013200000", "3629100.66"),
      worth(POOL, CORN, "70"),
      ...VAULT_WORTH[0.01],
    ],
  });
  await page.goto(`/contract/${LENDER}`);
  await expect(deposits(page)).toContainText("about $7.9K");
  await expect(rows(page, "Supplied and borrowed")).toHaveText([
    /^BEET.*\$24\.6K49,287\$16\.7K33,48668%.*\$7\.9K15,800$/,
    /^CORN.*\$21\$000%.*\$21$/,
  ]);

  await page.goto(`/contract/${POOL}`);
  const pool = panel(page, "In the pool");
  await expect(pool).toContainText("about $3.63M");
  await expect(
    pool.getByRole("listitem").filter({ hasText: "CORN" }),
  ).toHaveText(/no price known0\.000007$/);

  await page.goto(`/contract/${MARKET}`);
  const bets = panel(page, "Open bets");
  await expect(bets).toContainText("On a rising price33%$981 1,961");
  await expect(bets).toContainText("On a falling price67%$1.97K 3,948");
  await expect(bets).toContainText("Put in by traders$350 700");
  await bets.locator(`a[href$="${VAULT}"]`).click();
  await expect(page).toHaveURL(`/contract/${VAULT}`);
});

test("a contract that keeps nothing for others looks as it always did", async ({
  page,
}) => {
  await tellFigures(page, {});
  const valued = await tellValue(page, {});
  await page.goto(`/contract/${OTHER}`);
  await expect(panel(page, "What it holds")).toContainText("It holds");
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText(
    "Who is behind it",
  );
  await expect(deposits(page)).toHaveCount(0);
  expect(valued).toEqual([]);
});

test("what could not be loaded is missed only where it is expected", async ({
  page,
}) => {
  const lost = page.getByText("Could not load what it keeps for others.");
  await page.goto(`/contract/${OTHER}`);
  await expect(panel(page, "What it holds")).toContainText("It holds");
  await expect(lost).toHaveCount(0);
  await page.goto(`/contract/${VAULT}`);
  await expect(lost).toBeVisible();

  await tellFigures(page, { [VAULT]: TRADED });
  await page
    .getByRole("paragraph")
    .filter({ has: lost })
    .getByRole("button")
    .click();
  await expect(deposits(page)).toContainText("32,045.27");
  await expect(lost).toHaveCount(0);
});

test("a vault without its past still says what is in it now", async ({
  page,
}) => {
  await tellFigures(page, { [VAULT]: TRADED });
  await tellValue(page, VAULT_WORTH);
  await page.route(/\/contracts\/(C[^/]+\/figures|value)\?.*days=/, (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("about $16K");
  await expect(deposits(page)).toContainText(
    "Could not load how it was before.",
  );
  await expect(deposits(page)).toContainText(
    "Could not load how depositors did.",
  );
});

test("without dollars the amounts are still there", async ({ page }) => {
  await tellFigures(page, { [VAULT]: TRADED });
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("32,045.27");
  await expect(deposits(page)).toContainText(
    "Could not load what it is worth in dollars.",
  );

  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toHaveText(
    "Value kept-could not be loaded",
  );
  await expect(
    page.getByText("Could not load what it is worth in dollars."),
  ).toBeVisible();
});

test("an amount of an unknown token is not guessed", async ({ page }) => {
  await tellFigures(page, { [VAULT]: TRADED });
  await keepInLedger(page, LEDGER.slice(0, ALL.length));
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("320.5 billion smallest units");
});

test("a project with one vault leads with its value and its result", async ({
  page,
}) => {
  await tellFigures(
    page,
    { [VAULT]: TRADED, [MARKET]: marketOf(VAULT) },
    { [VAULT]: LOSING },
  );
  await tellValue(page, VAULT_WORTH);
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toHaveText(
    "Value keptabout $16K+60%since Dec 6",
  );
  await expect(stat(page, "Result for depositors")).toHaveText(
    "Result for depositors-2%before traders are paid, since Dec 6",
  );
  await expect(overTime(page)).toContainText(
    "All of it is 32,045.27 BEET in Farm vault",
  );
  const line = page.getByRole("slider", { name: "What its contracts kept" });
  await line.press("Home");
  await expect(overTime(page)).toContainText(
    "All of it was 20,000 BEET in Farm vault",
  );
  await line.blur();
  await expect(overTime(page).getByRole("listitem")).toHaveCount(0);
  await expect(panel(page, "Vaults")).toHaveCount(0);
  await expect(panel(page, "Open bets")).toContainText("Paid by Farm vault");
  await expect(rows(page, "Contracts").first()).toContainText("none directly");

  // both drawings go by the same days
  await overTime(page).getByRole("button", { name: "7d" }).click();
  await expect(
    panel(page, "Result for depositors").getByRole("button", { name: "7d" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(stat(page, "Value kept")).toContainText("since Dec 6");
});

const LARGE = {
  [VAULT]: vaultOf("300000000000", "300000000000"),
  [OTHER]: vaultOf("100000000000", "99000000000", { asset: CORN }),
};
const listVaults = (page: Page) =>
  listFarm(page, [
    [VAULT, "Farm vault", "vault"],
    [OTHER, "Barn vault", "vault"],
  ]);

test("what a project keeps is divided by token and by contract", async ({
  page,
}) => {
  await listVaults(page);
  await tellFigures(page, LARGE, {
    [OTHER]: [{ days: 9, said: { ...LARGE[OTHER] } }],
  });
  const now = [
    worth(VAULT, BEET, "300000000000", "6000"),
    worth(OTHER, CORN, "100000000000", "4000"),
  ];
  await tellValue(page, { 2: now, 1: now, 0.01: now });
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toContainText(
    "about $10K0%since Dec 24",
  );
  await expect(stat(page, "Vaults")).toHaveText("Vaults2all with money in");
  const parts = overTime(page).getByRole("listitem");
  await expect(parts).toHaveText([
    /^BEET30,000\$6K60%$/,
    /^CORN10,000\$4K40%$/,
  ]);
  const ring = page.getByRole("slider", { name: "What it consists of" });
  await ring.press("ArrowRight");
  await ring.press("ArrowRight");
  await expect(ring).toHaveAttribute("aria-valuetext", "CORN, about $4K, 40%");

  const line = page.getByRole("slider", { name: "What its contracts kept" });
  await line.press("Home");
  await expect(line).toHaveAttribute("aria-valuetext", /^about \$10K, Dec 24/);
  await expect(parts).toHaveText([
    /^BEET30,000\$6K60%$/,
    /^CORN10,000\$4K40%$/,
  ]);

  await overTime(page).getByRole("button", { name: "By contract" }).click();
  await expect(parts).toHaveText([
    /^Farm vault\$6K60%$/,
    /^Barn vault\$4K40%$/,
  ]);
});

/** Three days of two vaults, of which one grows and one stays. */
async function tellDays(page: Page) {
  await listVaults(page);
  await tellFigures(page, LARGE);
  const on = (beet: string, usd: string) => [
    worth(VAULT, BEET, beet, usd),
    worth(OTHER, CORN, "100000000000", "4000"),
  ];
  await tellValue(page, {
    2: on("50000000000", "1000"),
    1: on("200000000000", "4000"),
    0.01: on("300000000000", "6000"),
  });
}
const NOW_PARTS = [/^BEET30,000\$6K60%$/, /^CORN10,000\$4K40%$/];
const FIRST_PARTS = [/^BEET5,000\$1K20%$/, /^CORN10,000\$4K80%$/];
const DAY_PARTS = [/^BEET20,000\$4K50%$/, /^CORN10,000\$4K50%$/];

/** Where a share of the way across and down a drawing is. */
async function placeIn(page: Page, across: number, down: number) {
  const line = page.getByRole("slider", { name: "What its contracts kept" });
  await line.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await line.boundingBox())!;
  return [x + width * across, y + height * down] as const;
}

test("a mouse reads a day, and all that is beside it tells of the same one", async ({
  page,
}) => {
  await tellDays(page);
  await page.goto("/project/farm");
  const over = overTime(page);
  const parts = over.getByRole("listitem");
  await expect(parts).toHaveText(NOW_PARTS);
  await expect(over).toContainText("about $10KNow+100%since Dec 24");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const all = "h2, li, [role=slider]";
  const there = await placeIn(page, 0.5, 0.58);
  const before = await places(page, all);

  await page.mouse.move(...there);
  await expect(parts).toHaveText(DAY_PARTS);
  await expect(over).toContainText("about $8KDec 25+60%since Dec 24");
  // the line next to the pointer stands out in the list and in the ring
  await expect(parts.nth(1)).toHaveAttribute("data-marked", "");
  await expect(
    page.getByRole("slider", { name: "What it consists of" }),
  ).toHaveAttribute("aria-valuetext", "CORN, about $4K, 50%, Dec 25");
  expect(await places(page, all)).toEqual(before);

  await page.mouse.move(...(await placeIn(page, 0.5, -0.9)));
  await expect(parts).toHaveText(NOW_PARTS);
  await expect(over).toContainText("about $10KNow");
  await expect(parts.nth(1)).not.toHaveAttribute("data-marked");

  // far from any line it is about the day alone
  await page.mouse.move(...(await placeIn(page, 0.5, 0.95)));
  await expect(parts).toHaveText(DAY_PARTS);
  await expect(over.locator("[data-marked]")).toHaveCount(0);
});

test("a part is as high as its own amount, whatever the others are", async ({
  page,
}) => {
  await listVaults(page);
  await tellFigures(page, LARGE);
  const on = (beet: string, corn: string) => [
    worth(VAULT, BEET, "300000000000", beet),
    worth(OTHER, CORN, "100000000000", corn),
  ];
  await tellValue(page, { 1: on("9000", "1000"), 0.01: on("1000", "9000") });
  await page.goto("/project/farm");
  const over = overTime(page);
  const line = page.getByRole("slider", { name: "What its contracts kept" });
  const [corn, beet, total] = [0, 1, 6];
  const heightOf = async (part: number) =>
    100 -
    (await line
      .locator(`[data-dot="${part}"]`)
      .evaluate((dot) => parseFloat((dot as HTMLElement).style.top)));
  await line.press("Home");
  expect(await heightOf(beet)).toBeCloseTo(90);
  expect(await heightOf(corn)).toBeCloseTo(10);
  expect(await heightOf(total)).toBeCloseTo(100);
  await line.press("End");
  expect(await heightOf(beet)).toBeCloseTo(10);
  expect(await heightOf(corn)).toBeCloseTo(90);

  await over.getByRole("listitem").nth(1).hover();
  const surface = line.locator('path[data-shape="surface"]:not(.opacity-0)');
  await expect(surface).toHaveCount(1);
  await expect(surface).toHaveAttribute(
    "d",
    "M0.000 10.000L100.000 90.000L100.000 100.000L0.000 100.000Z",
  );
});

test("a total far above its parts leaves them the height, until it is asked for", async ({
  page,
}) => {
  const three = VAULTS.slice(0, 3);
  await listFarm(
    page,
    three.map((vault, index) => [vault, `Vault ${index}`, "vault"]),
  );
  await tellFigures(
    page,
    Object.fromEntries(three.map((vault) => [vault, LARGE[VAULT]])),
  );
  const now = three.map((vault) => worth(vault, BEET, "300000000000", "3000"));
  await tellValue(page, { 1: now, 0.01: now });
  await page.goto("/project/farm");
  const line = page.getByRole("slider", { name: "What its contracts kept" });
  const first = line.locator('path[data-shape="line"][data-line="0"]').first();
  await expect(first).toHaveAttribute("d", "M0.000 0.000L100.000 0.000");
  await page.getByRole("button", { name: "Show total" }).click();
  await expect(first).toHaveAttribute("d", "M0.000 66.667L100.000 66.667");
  await page.getByRole("button", { name: "Hide total" }).click();
  await expect(first).toHaveAttribute("d", "M0.000 0.000L100.000 0.000");
});

test("a part is the same one in the list, the ring and the drawing", async ({
  page,
}) => {
  await tellDays(page);
  await page.goto("/project/farm");
  const over = overTime(page);
  const parts = over.getByRole("listitem");
  const ring = page.getByRole("slider", { name: "What it consists of" });
  const line = page.getByRole("slider", { name: "What its contracts kept" });
  const faded = (drawing: typeof ring) =>
    drawing.locator('svg [class~="opacity-30"]');
  await expect(faded(ring)).toHaveCount(0);

  await parts.nth(1).hover();
  await expect(ring).toHaveAttribute("aria-valuetext", "CORN, about $4K, 40%");
  await expect(faded(ring)).toHaveCount(1);
  await expect(faded(line)).not.toHaveCount(0);

  await page.mouse.move(0, 0);
  await expect(faded(line)).toHaveCount(0);
  await ring.press("ArrowRight");
  await expect(parts.first()).toHaveAttribute("data-marked", "");
  await ring.blur();
  await parts.nth(1).getByRole("link").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(parts.nth(1)).toHaveAttribute("data-marked", "");
});

test("arrow keys walk from day to day, and leaving goes back to now", async ({
  page,
}) => {
  await tellDays(page);
  await page.goto("/project/farm");
  const parts = overTime(page).getByRole("listitem");
  const line = page.getByRole("slider", { name: "What its contracts kept" });
  await line.press("Home");
  await expect(parts).toHaveText(FIRST_PARTS);
  await expect(line).toHaveAttribute("aria-valuetext", /^about \$5K, Dec 24/);
  await line.press("ArrowRight");
  await expect(parts).toHaveText(DAY_PARTS);
  await line.blur();
  await expect(parts).toHaveText(NOW_PARTS);
});

test.describe("with a finger", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a drag across reads, one down scrolls, and a day stays until it is left", async ({
    page,
  }) => {
    await tellDays(page);
    await page.goto("/project/farm");
    const over = overTime(page);
    const parts = over.getByRole("listitem");
    await expect(parts).toHaveText([/^BEET.*60%$/, /^CORN.*40%$/]);
    const back = over.getByRole("button", { name: "Back to now" });
    await expect(back).toBeHidden();
    const client = await page.context().newCDPSession(page);
    const touch = (
      type: "touchStart" | "touchMove",
      [x, y]: readonly number[],
    ) =>
      client.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: [{ x, y }],
      });
    const lift = () =>
      client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });

    await touch("touchStart", await placeIn(page, 0.9, 0.5));
    for (const across of [0.7, 0.4, 0.2, 0.1]) {
      await touch("touchMove", await placeIn(page, across, 0.5));
    }
    await lift();
    await expect(over).toContainText("about $5KDec 24");
    await expect(parts).toHaveText([/^BEET.*20%$/, /^CORN.*80%$/]);
    await back.click();
    await expect(over).toContainText("about $10KNow");

    const from = await placeIn(page, 0.5, 0.9);
    const scrolled = await page.evaluate(() => scrollY);
    await touch("touchStart", from);
    for (const up of [30, 60, 90, 120]) {
      await touch("touchMove", [from[0], from[1] - up]);
    }
    await lift();
    await expect
      .poll(() => page.evaluate(() => scrollY))
      .toBeGreaterThan(scrolled + 40);
    await expect(over).toContainText("about $10KNow");

    await page.touchscreen.tap(...(await placeIn(page, 0.5, 0.5)));
    await expect(over).toContainText("about $8KDec 25");
    await page.getByRole("heading", { name: "Value over time" }).tap();
    await expect(over).toContainText("about $10KNow");
  });
});

/** In how many ways a drawing was looked at while somebody did something. */
async function looksDuring(page: Page, act: () => Promise<void>) {
  await page.evaluate(() => {
    const drawing = document.querySelector("[role=slider] svg > g")!;
    const look = () => drawing.getAttribute("transform");
    const looks = new Set([look()]);
    new MutationObserver(() => looks.add(look())).observe(drawing, {
      attributes: true,
    });
    Object.assign(window, { looks });
  });
  await act();
  await page.clock.runFor(1000);
  return page.evaluate(
    () => (window as unknown as { looks: Set<string> }).looks.size,
  );
}

test("another division moves the same drawing, which nothing below feels", async ({
  page,
}) => {
  await tellDays(page);
  await page.goto("/project/farm");
  const over = overTime(page);
  await expect(over.getByRole("listitem")).toHaveText(NOW_PARTS);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const before = await places(page, "h2, [role=slider]");
  const byContract = over.getByRole("button", { name: "By contract" });
  const byToken = over.getByRole("button", { name: "By token" });
  // whoever is faster than the drawing gets what was asked for last
  await byContract.click();
  await byToken.click();
  await byContract.click();
  await expect(over.getByRole("listitem")).toHaveText([
    /^Farm vault\$6K60%$/,
    /^Barn vault\$4K40%$/,
  ]);
  await expect(byContract).toHaveAttribute("aria-pressed", "true");
  await page.clock.runFor(1000);
  expect(await places(page, "h2, [role=slider]")).toEqual(before);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`another range ${reducedMotion === "reduce" ? "is there at once without" : "comes with"} movement`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await listVaults(page);
    await tellFigures(page, LARGE);
    const on = (usd: string) => [
      worth(VAULT, BEET, "300000000000", usd),
      worth(OTHER, CORN, "100000000000", "4000"),
    ];
    await tellValue(page, {
      9: on("9000"),
      8: on("7000"),
      2: on("2000"),
      1: on("3000"),
      0.01: on("6000"),
    });
    await page.goto("/project/farm");
    const line = page.getByRole("slider", { name: "What its contracts kept" });
    await expect(line).toHaveAttribute("aria-valuemax", "4");
    const looks = await looksDuring(page, async () => {
      await overTime(page).getByRole("button", { name: "7d" }).click();
      await expect(line).toHaveAttribute("aria-valuemax", "2");
    });
    if (reducedMotion === "no-preference") {
      expect(looks).toBeGreaterThan(3);
      return;
    }
    expect(looks).toBe(1);
    expect(
      await page.evaluate(() =>
        document
          .getAnimations()
          .filter(({ playState }) => playState === "running")
          .map((one) => (one.effect as KeyframeEffect).target?.className),
      ),
    ).toEqual([]);
    await line.press("Home");
    await expect(overTime(page)).toContainText("about $6KDec 24");
  });
}

test("a table puts what a reader asks for first", async ({ page }) => {
  await listVaults(page);
  await tellFigures(page, LARGE, {
    [VAULT]: [{ days: 9, said: vaultOf("303000000000", "300000000000") }],
    [OTHER]: [
      { days: 9, said: vaultOf("50000000000", "50000000000", { asset: CORN }) },
    ],
  });
  await tellValue(page, {
    0.01: [
      worth(VAULT, BEET, "300000000000", "6000"),
      worth(OTHER, CORN, "100000000000", "4000"),
    ],
  });
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toContainText(
    "too new to tell how it changed",
  );
  await expect(panel(page, "What it consists of")).toBeVisible();
  const vaults = rows(page, "Vaults");
  await expect(vaults).toHaveText([
    /^Farm vault\$6K30,000 ?BEETchange -1\.0% since Dec 17.*-0\.99%/,
    /^Barn vault\$4K10,000 ?CORNchange \+100% since Dec 17.*\+1\.01% ?/,
  ]);
  await panel(page, "Vaults")
    .getByRole("button", { name: "Result for depositors" })
    .click();
  await expect(vaults.first()).toContainText("Barn vault");
  await expect(
    page.getByRole("columnheader", { name: "Result for depositors" }),
  ).toHaveAttribute("aria-sort", "descending");
});

test("a day without a reading is no loss, and what is new is no gain", async ({
  page,
}) => {
  await listVaults(page);
  await tellFigures(page, LARGE);
  const [farm, barn] = [
    worth(VAULT, BEET, "300000000000", "6000"),
    worth(OTHER, CORN, "100000000000", "4000"),
  ];
  await tellValue(page, {
    9: [farm],
    8: [farm],
    4: [farm, barn],
    3: [farm],
    0.01: [farm, barn],
  });
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toContainText(
    "about $10K0%since Dec 22",
  );
  const line = page.getByRole("slider", { name: "What its contracts kept" });
  await expect(line).toHaveAttribute("aria-valuemax", "2");
  await overTime(page).getByText("How this is counted").click();
  await expect(overTime(page)).toContainText("stands in for up to 7 days");
});

test("lending tells what is borrowed, and pools how many there are", async ({
  page,
}) => {
  await listFarm(page, [
    [LENDER, "Farm loans", "pool"],
    [POOL, "Farm pool", "pool"],
  ]);
  await tellFigures(page, { [LENDER]: LENDING, [POOL]: SWAPS });
  await tellValue(page, {
    0.01: [
      worth(LENDER, BEET, "158008800000", "7900.44"),
      worth(LENDER, CORN, "10000000"),
      worth(POOL, BEET, "72582013200000", "3629100.66"),
      worth(POOL, CORN, "70"),
    ],
  });
  await page.goto("/project/farm");
  await expect(stat(page, "Borrowed")).toHaveText(
    "Borrowedabout $16.7K68% of what people put in",
  );
  await expect(rows(page, "Swap pools")).toHaveText(
    /^Farm pool.*\$3\.63Mone has no price$/,
  );
  await page.getByText("How this is counted").click();
  await expect(
    page.getByText("because there is no price to trust"),
  ).toContainText("CORN");

  await tellFigures(page, { [POOL]: SWAPS });
  await page.reload();
  await expect(stat(page, "Swap pools")).toHaveText(
    "Swap pools1all with money in",
  );
});

test("where nothing has a price the page says so and shows amounts", async ({
  page,
}) => {
  await listVaults(page);
  await tellFigures(page, LARGE);
  await tellValue(page, {
    0.01: [worth(VAULT, BEET, "1"), worth(OTHER, CORN, "1")],
  });
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toHaveText(
    "Value kept-no price is known for it",
  );
  await expect(overTime(page)).toHaveCount(0);
  await expect(rows(page, "Vaults").first()).toContainText("30,000");
});

for (const width of [320, 390]) {
  test(`hostile names and huge amounts fit ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const largest = String(2n ** 127n - 1n);
    await listFarm(
      page,
      VAULTS.map((vault, index) => [
        vault,
        `${"W".repeat(60)}${index}`,
        "vault",
      ]),
    );
    await tellFigures(
      page,
      Object.fromEntries(
        VAULTS.map((vault) => [vault, vaultOf(largest, largest)]),
      ),
    );
    const now = VAULTS.map((vault) => worth(vault, BEET, largest, largest));
    await tellValue(page, { 1: now, 0.01: now });
    await page.goto("/project/farm");
    await expect(stat(page, "Value kept")).toContainText("over $1T");
    await expect(overTime(page)).toContainText("7 other contracts");
    const line = page.getByRole("slider", { name: "What its contracts kept" });
    await line.press("Home");
    expect(await sideways(page)).toEqual([]);
  });
}

test("many vaults start with the largest", async ({ page }) => {
  await listFarm(
    page,
    VAULTS.map((vault, index) => [
      vault,
      `Vault ${String.fromCharCode(65 + index)}`,
      "vault",
    ]),
  );
  await tellFigures(
    page,
    Object.fromEntries(
      VAULTS.map((vault, index) => [
        vault,
        vaultOf(`${index + 1}0000000000`, "10000000000"),
      ]),
    ),
  );
  await tellValue(page, {});
  await page.goto("/project/farm");
  const list = rows(page, "Vaults");
  await expect(list).toHaveCount(8);
  await expect(list.first()).toContainText("Vault L");
  await panel(page, "Vaults")
    .getByRole("button", { name: "Show 4 more" })
    .click();
  await expect(list).toHaveCount(12);
  await expect(list.last()).toContainText("Vault A");
});

test("only the vaults that are shown are asked how they did", async ({
  page,
}) => {
  await listFarm(
    page,
    VAULTS.map((vault, index) => [vault, `Vault ${index}`, "vault"]),
  );
  const asked = await tellFigures(
    page,
    Object.fromEntries(
      VAULTS.map((vault, index) => [
        vault,
        vaultOf(`${index + 1}0000000000`, "10000000000"),
      ]),
    ),
  );
  await tellValue(page, {});
  await page.goto("/project/farm");
  const pasts = () => asked.filter((path) => path.includes("days=")).length;
  const vaults = panel(page, "Vaults");
  const byResult = vaults.getByRole("button", { name: "Result for" });
  await expect(rows(page, "Vaults").last()).toContainText("Vault 4");
  await expect.poll(pasts).toBe(8);
  // the best of eight is not the best of all
  await expect(byResult).toHaveCount(0);
  await vaults.getByRole("button", { name: "Show 4 more" }).click();
  await expect.poll(pasts).toBe(12);
  await byResult.click();
  await vaults.getByRole("button", { name: "Show fewer" }).click();
  await expect(rows(page, "Vaults").first()).toContainText("Vault 11");
});

const BACKSTOP: [string, string] = [OTHER, "Farm backstop"];
const FACTORY: [string, string, string] = [PLACE, "Farm factory", "factory"];

test("what a project names counts too, by the name it gives itself", async ({
  page,
}) => {
  await listFarm(page, [BACKSTOP, FACTORY, [VAULT, "Farm vault", "vault"]]);
  const brought = {
    [LENDER]: { of: OTHER, name: "Farm \u202evault" },
    [POOL]: { of: PLACE, open: true },
    [VAULT]: { of: OTHER, name: "Another name" },
  };
  const asked = await tellFigures(
    page,
    { [LENDER]: LENDING, [POOL]: SWAPS, [VAULT]: LARGE[VAULT] },
    {},
    brought,
  );
  await tellValue(
    page,
    {
      0.01: [
        worth(LENDER, BEET, "158008800000", "5000"),
        worth(POOL, BEET, "72582013200000", "3000"),
        worth(VAULT, BEET, "300000000000", "2000"),
      ],
    },
    brought,
  );
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toContainText("about $10K");
  const makeup = panel(page, "What it consists of");
  await expect(makeup.getByRole("listitem")).toHaveText([
    /^C\w+\.\.\.\w+ ?calls itself Farm .vault\$5K50%$/,
    /^BEET\/CORN poolC\w+\.\.\.\w+\$3K30%$/,
    /^Farm vault\$2K20%$/,
  ]);
  const ring = page.getByRole("slider", { name: "What it consists of" });
  await ring.press("ArrowRight");
  await expect(ring).toHaveAttribute(
    "aria-valuetext",
    /^C\w+\.\.\.\w+ calls itself Farm .vault, about \$5K, 50%$/,
  );
  await expect(rows(page, "Swap pools")).toHaveText(
    /^BEET\/CORN poolC\w+\.\.\.\w+/,
  );
  await expect(panel(page, "Supplied and borrowed")).toContainText(
    "calls itself Farm",
  );
  await makeup.getByText("How this is counted").click();
  await expect(makeup).toContainText("Only contracts that Soroscan knows");
  await expect(makeup).toContainText("nobody has checked it");
  await expect(makeup).toContainText(
    "Anybody can create a contract with Farm factory, so some",
  );
  expect(asked.filter((path) => path.startsWith("/contracts/figures"))).toEqual(
    [expect.stringContaining("contracts=")],
  );

  // each page is about its own contract alone
  await page.goto(`/contract/${LENDER}`);
  await expect(deposits(page)).toContainText("about $5K");
  await page.goto(`/contract/${OTHER}`);
  await expect(panel(page, "What it holds")).toContainText("It holds");
  await expect(deposits(page)).toHaveCount(0);
});

test("what only a vault itself claims does not count", async ({ page }) => {
  const brought = {
    [LENDER]: { of: PLACE, name: "Honest", open: true },
    [POOL]: { of: PLACE, name: "Liar", open: true },
  };
  const holding = (total: string, isKnown: boolean) =>
    vaultOf(total, total, {
      parts: [
        {
          contract: MARKET,
          name: "Somewhere",
          amount: total,
          paused: false,
          is_known: isKnown,
          ...(isKnown && { lent_to: OTHER }),
        },
      ],
    });
  await listFarm(page, [FACTORY]);
  await tellFigures(
    page,
    {
      [LENDER]: holding("300000000000", true),
      [POOL]: holding("9000000000000000", false),
    },
    {},
    brought,
  );
  await tellValue(
    page,
    {
      0.01: [
        { ...worth(LENDER, BEET, "300000000000", "6000"), inside: OTHER },
        { contract: POOL, asset: BEET, unproven: true },
      ],
    },
    brought,
  );
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toContainText("about $6K");
  await expect(rows(page, "Vaults")).toHaveText([
    /calls itself Honest\$6K30,000/,
    /calls itself Liar900M ?BEETnot counted/,
  ]);
  await page.getByText("How this is counted").click();
  const reason = page.getByRole("listitem").filter({ hasText: "put it says" });
  await expect(reason).toContainText("Liar");
  await expect(reason).not.toContainText("Honest");
  await expect(
    page.getByText("because there is no price to trust"),
  ).toHaveCount(0);

  await page.goto(`/contract/${POOL}`);
  await expect(deposits(page)).toContainText("Not counted, because only");
  await expect(deposits(page)).toContainText("100% of it, not counted");
  await page.goto(`/contract/${LENDER}`);
  await expect(deposits(page)).toContainText(/Somewhere.*lent to/);
  await expect(deposits(page)).not.toContainText("not counted");
});

test("a pool of unknown code is shown, but none of it counts", async ({
  page,
}) => {
  const brought = {
    [POOL]: { of: PLACE, open: true },
    [OTHER]: { of: PLACE, open: true },
    [LENDER]: { of: PLACE, name: "Loans", open: true },
  };
  await listFarm(page, [FACTORY]);
  const claimed = (contract: string) =>
    [BEET, CORN].map((asset) => ({ contract, asset, unproven: true }));
  await tellFigures(
    page,
    { [POOL]: SWAPS, [OTHER]: SWAPS, [LENDER]: LENDING },
    {},
    brought,
  );
  await tellValue(
    page,
    {
      0.01: [
        worth(OTHER, BEET, "72582013200000", "6000"),
        worth(OTHER, CORN, "70", "2"),
        ...claimed(POOL),
        ...claimed(LENDER),
      ],
    },
    brought,
  );
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toContainText("about $6K");
  await expect(stat(page, "Borrowed")).toHaveText(
    "Borrowed-nothing proves what is in them",
  );
  await expect(rows(page, "Swap pools")).toHaveText([
    /BEET\/CORN pool.*\$6K$/,
    /BEET\/CORN pool.*7\.258M.*not counted$/,
  ]);
  const loans = panel(page, "Supplied and borrowed");
  await expect(loans).toContainText("not counted");
  await expect(loans).toContainText("49,287");
  await expect(loans).not.toContainText("$");
  await page.getByText("How this is counted").click();
  const reason = page
    .getByRole("listitem")
    .filter({ hasText: "nobody knows its code" });
  await expect(reason.locator("a")).toHaveCount(2);
  await expect(reason.locator(`a[href$="${POOL}"]`)).toHaveCount(1);
  await expect(page.getByText("put it says")).toHaveCount(0);
  await expect(
    page.getByText("because there is no price to trust"),
  ).toHaveCount(0);

  await page.goto(`/contract/${POOL}`);
  const pool = panel(page, "In the pool");
  await expect(pool).toContainText(
    "Not counted, because only the contract itself says that it is there.",
  );
  await expect(pool.getByRole("listitem")).toHaveText([
    /^BEET.*not counted7,258,201/,
    /^CORN.*not counted0\.000007$/,
  ]);
});

test("pools of which nobody knows the code have no money in", async ({
  page,
}) => {
  const brought = { [POOL]: { of: PLACE, open: true } };
  await listFarm(page, [FACTORY]);
  await tellFigures(page, { [POOL]: SWAPS }, {}, brought);
  await tellValue(
    page,
    { 0.01: [{ contract: POOL, asset: BEET, unproven: true }] },
    brought,
  );
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toHaveText(
    "Value kept-nothing proves what is in them",
  );
  await expect(stat(page, "Swap pools")).toHaveText(
    "Swap pools10 with money in",
  );
});

test("what was not read for a week leaves no step behind, and is named", async ({
  page,
}) => {
  await listVaults(page);
  await tellFigures(page, LARGE);
  const [farm, barn] = [
    worth(VAULT, BEET, "300000000000", "6000"),
    worth(OTHER, CORN, "100000000000", "4000"),
  ];
  await tellValue(page, { 12: [farm, barn], 8: [farm, barn], 0.01: [farm] });
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toContainText(
    "about $6K0%since Dec 14",
  );
  const over = overTime(page);
  await over.getByText("How this is counted").click();
  const reason = over
    .getByRole("listitem")
    .filter({ hasText: "was not read for more than 7 days" });
  await expect(reason).toContainText("Barn vault");
  await expect(reason).not.toContainText("Farm vault");
});

test("an old total does not pass for what is there now", async ({ page }) => {
  await tellFigures(page, { [VAULT]: TRADED });
  await tellValue(page, { 10: VAULT_WORTH[10] });
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText(
    "Not counted, because it was not read for more than 7 days.",
  );
  await expect(deposits(page)).not.toContainText("$");
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toHaveText(
    "Value kept-not read for more than 7 days",
  );
});

test("the ring and the list give what is only of another day one color", async ({
  page,
}) => {
  const all = VAULTS.slice(0, 3);
  await listFarm(
    page,
    all.map((vault, index) => [vault, `Vault ${index}`, "vault"]),
  );
  await tellFigures(
    page,
    Object.fromEntries(all.map((vault) => [vault, LARGE[VAULT]])),
  );
  const on = (...usd: string[]) =>
    all.map((vault, index) => worth(vault, BEET, "300000000000", usd[index]));
  await tellValue(page, {
    1: on("3000", "2000", "1000"),
    0.01: on("3", "2", "0"),
  });
  await page.goto("/project/farm");
  await page
    .getByRole("slider", { name: "What its contracts kept" })
    .press("Home");
  const parts = overTime(page).getByRole("listitem");
  await expect(parts.last()).toContainText("Other contracts");
  const ring = page.getByRole("slider", { name: "What it consists of" });
  await expect(ring.locator("circle")).toHaveCount(3);
  await expect(ring.locator("circle").last()).toHaveClass(
    /stroke-muted-foreground/,
  );
});

test("only a list of what is known says that it can be more", async ({
  page,
}) => {
  await tellFigures(page, { [VAULT]: TRADED });
  await tellValue(page, VAULT_WORTH);
  await page.goto("/project/farm");
  await overTime(page).getByText("How this is counted").click();
  await expect(overTime(page)).toContainText(
    "Only contracts that Soroscan knows are counted.",
  );
  await expect(overTime(page)).not.toContainText("nobody has checked it");
  await expect(overTime(page)).not.toContainText("Anybody can create");
});

for (const width of [320, 1280]) {
  test(`hundreds of pools come in steps on ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await listFarm(page, [FACTORY]);
    const pools = Array.from({ length: 300 }, (_, index) =>
      StrKey.encodeContract(Buffer.from(String(index).padStart(32, "0"))),
    );
    const brought = Object.fromEntries(
      pools.map((pool, index) => [
        pool,
        { of: PLACE, name: `${"W".repeat(60)}${index}` },
      ]),
    );
    const asked = await tellFigures(
      page,
      Object.fromEntries(pools.map((pool) => [pool, SWAPS])),
      {},
      brought,
    );
    const valued = await tellValue(
      page,
      Object.fromEntries(
        [1, 0.01].map((ago) => [
          ago,
          pools.map((pool, index) => worth(pool, BEET, "7", String(index + 1))),
        ]),
      ),
      brought,
    );
    await page.goto("/project/farm");
    await expect(stat(page, "Swap pools")).toContainText("300");
    await expect(stat(page, "Value kept")).toContainText("about $45.2K");
    await expect(rows(page, "Swap pools")).toHaveCount(8);
    await expect(rows(page, "Contracts")).toHaveCount(1);
    await panel(page, "Swap pools")
      .getByRole("button", { name: "Show 20 more of 300" })
      .click();
    await expect(rows(page, "Swap pools")).toHaveCount(28);
    await expect(overTime(page)).toContainText("295 other contracts");
    expect(await sideways(page)).toEqual([]);
    expect([asked.length, valued.length]).toEqual([1, 2]);
  });
}

test("bets in dollars are said once", async ({ page }) => {
  const usdc = USDC.contractId(Networks.PUBLIC);
  await keepInLedger(page, [
    ...LEDGER,
    instance(usdc, builtIn(), [
      pair(
        symbol("METADATA"),
        xdr.ScVal.scvMap([
          pair(symbol("decimal"), xdr.ScVal.scvU32(7)),
          pair(symbol("name"), string(`USDC:${USDC.getIssuer()}`)),
          pair(symbol("symbol"), string("USDC")),
        ]),
      ),
    ]),
  ]);
  const { market } = marketOf(VAULT);
  await tellFigures(page, {
    [MARKET]: { kind: "market", market: { ...market, asset: usdc } },
  });
  await tellValue(page, { 0.01: [worth(VAULT, usdc, "10000000", "1")] });
  await page.goto(`/contract/${MARKET}`);
  const bets = panel(page, "Open bets");
  await expect(bets).toContainText(/On a rising price33%\$1\.96KOn a falling/);
  await expect(bets).toContainText("All in USDC");

  // without a price, the amounts are all there is
  await tellValue(page, {});
  await page.reload();
  await expect(bets).toContainText("1,961.3");
});

test("a project says that it could not load what its contracts keep", async ({
  page,
}) => {
  await page.goto("/project/farm");
  await expect(
    page.getByText("Could not load what its contracts keep."),
  ).toBeVisible();
  await expect(stat(page, "Value kept")).toContainText("could not be loaded");
  await expect(panel(page, "Contracts")).toBeVisible();
});

test("nothing to read moves when the figures arrive", async ({ page }) => {
  const [arrive, answer] = wait();
  await tellFigures(page, { [VAULT]: TRADED });
  await tellValue(page, VAULT_WORTH);
  await page.route(/\/contracts\/value\?.*days=/, async (route) => {
    await arrive;
    await route.fallback();
  });
  await page.goto(`/contract/${VAULT}`);
  await expect(panel(page, "What it holds")).toBeVisible();
  await expect(panel(page, "What it holds")).not.toContainText("It holds");
  await page.goto("/project/farm");
  await expect(stat(page, "Value kept")).toBeVisible();
  await expect(rows(page, "Contracts").first()).not.toContainText("none");
  await expect(stat(page, "Calls in 7 days")).toHaveText("Calls in 7 days");
  answer();
  await expect(stat(page, "Value kept")).toContainText("about $16K");
  await expect(rows(page, "Contracts").first()).toContainText("none directly");
});

test.describe("figures that never come", () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/\/contracts\/([^/]*\/?figures|value)\?/, () => {});
  });

  test("hold back nothing where no money is expected", async ({ page }) => {
    await listFarm(page, [[OTHER, "Farm shop"]]);
    await page.goto(`/contract/${OTHER}`);
    await expect(panel(page, "What it holds")).toContainText("It holds");
    await page.goto("/project/farm");
    await expect(rows(page, "Contracts").first()).toContainText("none");
    await expect(stat(page, "Calls in 7 days")).not.toHaveText(
      "Calls in 7 days",
    );
  });

  test("hold back the rest for three seconds where money is kept", async ({
    page,
  }) => {
    for (const [path, rest] of [
      [`/contract/${VAULT}`, () => panel(page, "What it holds")],
      ["/project/farm", () => rows(page, "Contracts").first()],
    ] as const) {
      await page.goto(path);
      await page.clock.runFor(1000);
      await expect(page.locator("main")).not.toContainText(/It holds|none/);
      await page.clock.runFor(3000);
      await expect(rest()).toContainText(/It holds|none/);
    }
  });
});

test("nothing on its way breaks the page apart", async ({ page }) => {
  await tellFigures(page, { [VAULT]: TRADED });
  await page.route(/\/contracts\/value\?/, () => {});
  await page.goto(`/contract/${VAULT}`);
  await expect(deposits(page)).toContainText("Works with");
  // a browser would close the paragraph before it
  await expect(page.locator("p div")).toHaveCount(0);
});

test("the list of projects can start with those that keep the most", async ({
  page,
}) => {
  await labelWith(page, {
    names: [
      named(VAULT, "Farm vault", "vault"),
      { ...named(OTHER, "Barn vault", "vault"), project: "barn" },
      { ...named(PLACE, "Shop"), project: "shop" },
    ],
    projects: ["Farm", "Barn", "Shop"].map((name) => ({
      id: name.toLowerCase(),
      name,
      kind: "defi",
      about: "People save here.",
    })),
  });
  await tellValue(page, {
    0.01: [
      worth(VAULT, BEET, "1", "6000"),
      worth(OTHER, CORN, "1", "17685000.12"),
    ],
  });
  await page.goto("/projects");
  await page.getByRole("button", { name: "Most used" }).click();
  await page.getByRole("menuitemradio", { name: "Most money kept" }).click();
  await expect(page).toHaveURL(/sort=value/);
  const names = page.locator("main li a");
  await expect(names).toHaveText([/^Barn/, /^Farm/, /^Shop/]);
  await expect(page.locator("main li").first()).toContainText("$17.7M kept");
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(
    page.getByRole("columnheader", { name: "Value kept" }),
  ).toHaveAttribute("aria-sort", "descending");
  await expect(page.locator("tbody tr").nth(1)).toContainText("$6K");
});

test("without any value there is no order by it", async ({ page }) => {
  await page.goto("/projects?sort=value&view=list");
  await expect(page.locator("tbody tr").first()).toContainText("Farm");
  await expect(
    page.getByRole("columnheader", { name: "Value kept" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Most used" })).toBeVisible();
});

for (const width of [320, 390, 768, 1280]) {
  test(`fits a screen of ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const largest = String(2n ** 127n - 1n);
    await listFarm(page, [
      [VAULT, "Farm vault with a name that is rather long", "vault"],
      [LENDER, "Farm loans", "pool"],
      [POOL, "Farm pool", "pool"],
      [MARKET, "Farm market", "market"],
    ]);
    await tellFigures(
      page,
      {
        [VAULT]: vaultOf(largest, largest, {
          asset: null,
          parts: [
            {
              contract: PLACE,
              name: "W".repeat(80),
              amount: "7",
              paused: true,
            },
          ],
        }),
        [LENDER]: LENDING,
        [POOL]: SWAPS,
        [MARKET]: marketOf(VAULT),
      },
      {
        [VAULT]: [
          { days: 3, said: vaultOf(largest, "99999", { asset: null }) },
        ],
      },
    );
    const now = [
      worth(LENDER, BEET, "158008800000", "7900.44"),
      worth(LENDER, CORN, "10000000", "2"),
      worth(POOL, BEET, "72582013200000", "9629.66"),
      { contract: VAULT },
    ];
    await tellValue(page, { 1: now, 0.01: now });
    await page.goto(`/contract/${VAULT}`);
    await expect(deposits(page)).toContainText("smallest units");
    expect(await sideways(page)).toEqual([]);
    await page.goto(`/contract/${LENDER}`);
    await expect(rows(page, "Supplied and borrowed")).toHaveCount(2);
    expect(await sideways(page)).toEqual([]);
    await page.goto("/project/farm");
    await expect(overTime(page)).toContainText("How this is counted");
    await expect(panel(page, "Open bets")).toBeVisible();
    expect(await sideways(page)).toEqual([]);
  });
}
