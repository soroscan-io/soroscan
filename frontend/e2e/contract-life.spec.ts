import { expect, test, type Page, type Route } from "@playwright/test";
import { Asset, Networks } from "@stellar/stellar-sdk/base";
import { batch } from "../src/lib/archive/ledgers.fixture";
import {
  builtIn,
  code,
  contractAddress,
  instance,
  kept,
  lentBy,
  ownCode,
  pair,
  string,
  symbol,
  tagged,
} from "../src/lib/ledger-entry.fixture";
import { imports, wasmWith } from "../src/lib/wasm.fixture";
import * as xdr from "@stellar/stellar-sdk/xdr";
import {
  accountOf,
  blockLiveHosts,
  contractOf,
  hashIn,
  INDEXER,
  keepInLedger,
  labelWith,
  LEDGER_ARCHIVE,
  LIFE_PAGE,
  RPC_PROVIDERS,
  sideways,
  tellLife,
  wait,
  type PastEvent,
} from "./hermetic";

const [CONTRACT, FACTORY, LENDER] = [7, 8, 9].map(contractOf);
const [MAKER, USER, RELAYER] = [11, 12, 13].map(accountOf);
const PAGE = `/contract/${CONTRACT}`;
const HISTORY = `${PAGE}?tab=history`;

const [FIRST, SECOND, THIRD] = ["01", "02", "03"].map((byte) =>
  byte.repeat(32),
);
const bytesOf = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

const LIST = {
  names: [
    {
      address: MAKER,
      name: "Farm",
      kind: "service",
      source: "https://farm.example",
    },
    {
      address: FACTORY,
      name: "Farm factory",
      kind: "protocol",
      source: "https://farm.example",
    },
  ],
};

const MADE: PastEvent = {
  what: "created",
  ledger: 100,
  closed_at: "2024-07-01T12:00:00Z",
  source: MAKER,
  called: FACTORY,
  function: "deploy",
  code: FIRST,
  until: 120_100,
};

/** Somebody pays for some more time, on the way to something else. */
const extendedIn = (ledger: number, until = ledger + 1000): PastEvent => ({
  what: "extended",
  ledger,
  closed_at: "2026-12-20T08:00:00Z",
  source: USER,
  called: CONTRACT,
  function: "lend",
  until,
});

const STORY: PastEvent[] = [
  extendedIn(880, 2000), // which it still has
  {
    what: "changed",
    ledger: 700,
    closed_at: "2026-03-05T09:00:00Z",
    source: USER,
    called: CONTRACT,
    function: "upgrade",
    code: THIRD,
  },
  {
    what: "restored",
    ledger: 600,
    closed_at: "2026-02-01T09:00:00Z",
    source: USER,
    until: 121_560,
  },
  {
    what: "changed",
    ledger: 300,
    closed_at: "2025-01-02T09:00:00Z",
    source: MAKER,
    called: CONTRACT,
    function: "upgrade",
    code: SECOND,
  },
  MADE,
];

/** Puts the contract into the ledger, with this code as its own. */
const runs = (
  page: Page,
  hash: string,
  life: Parameters<typeof keepInLedger>[2] = {},
) =>
  keepInLedger(
    page,
    [
      instance(CONTRACT, ownCode(bytesOf(hash))),
      code(bytesOf(hash), wasmWith(imports("l.6"))),
    ],
    life,
  );

/** The archive, with the ledgers of the fixture. */
const openArchive = (page: Page) =>
  page.route(LEDGER_ARCHIVE, (route) =>
    route.fulfill({
      body: Buffer.from(batch),
      contentType: "application/octet-stream",
    }),
  );

const fact = (page: Page, label: string) =>
  page
    .locator('[data-slot="panel"]')
    .getByRole("term")
    .filter({ hasText: label })
    .locator("..");
const row = (page: Page, index: number) => page.getByRole("row").nth(index);
const choice = (page: Page, name: RegExp) =>
  page.getByRole("group", { name: "What to show" }).getByRole("link", { name });
const linkOf = (event: PastEvent) =>
  `/tx/${hashIn(event.ledger)}?ledger=${event.ledger}`;

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await labelWith(page, LIST);
  await runs(page, THIRD);
});

test("a contract says who made it, who changed its code and who keeps it", async ({
  page,
}) => {
  await tellLife(page, CONTRACT, STORY);
  await page.goto(PAGE);

  const maker = fact(page, "Made by");
  await expect(maker).toContainText(/Farm.*on Jul 1, 2024 via.*Farm factory/);
  await expect(
    maker.locator(`[data-address="${MAKER}"]`).getByRole("link"),
  ).toHaveAttribute("href", `/account/${MAKER}`);
  await expect(
    maker.getByRole("link", { name: "Jul 1, 2024" }),
  ).toHaveAttribute("href", linkOf(MADE));
  // whose a contract is comes before all else about it
  await expect(
    page.locator('[data-slot="panel"]').getByRole("term").first(),
  ).toContainText("Made by");

  const changed = fact(page, "Code changed");
  await expect(changed).toContainText(/Twicelast .* ago by/);
  await expect(changed.locator(`[data-address="${USER}"]`)).toBeVisible();
  await expect(changed.locator("time").locator("..")).toHaveAttribute(
    "href",
    linkOf(STORY[1]),
  );

  const life = fact(page, "Stays active for");
  await expect(life).toContainText(/until ledger 2,000extended .* ago by/);
  await expect(life.locator(`[data-address="${USER}"]`)).toBeVisible();
  // the new facts say more
  await expect(page.getByText("Last updated ledger")).toHaveCount(0);
});

test("a contract that never changed says so, and its maker is who agreed", async ({
  page,
}) => {
  const { called, function: name, ...made } = MADE;
  expect([called, name]).toEqual([FACTORY, "deploy"]);
  // somebody else passed it on to the network
  await tellLife(page, CONTRACT, [
    { ...made, source: RELAYER, deployer: MAKER, code: THIRD, until: 2000 },
  ]);
  await page.goto(PAGE);

  await expect(fact(page, "Made by")).toContainText(/Farm.*on Jul 1, 2024$/);
  await expect(fact(page, "Code changed")).toContainText(
    "Neverit still runs the code it was made with",
  );
  await expect(fact(page, "Stays active for")).toContainText(
    "not extended since it was made",
  );

  await page.getByRole("tab", { name: "History" }).click();
  await expect(row(page, 1)).toContainText(/^MadeFarm.*sent by.*GA/);
  await expect(page.getByRole("row")).toHaveCount(2);
});

test("whoever sets up the contract of a token is not said to have made it", async ({
  page,
}) => {
  const token = new Asset("CARROT", MAKER).contractId(Networks.PUBLIC);
  await keepInLedger(page, [
    instance(token, builtIn(), [
      pair(
        symbol("METADATA"),
        xdr.ScVal.scvMap([
          pair(symbol("decimal"), xdr.ScVal.scvU32(7)),
          pair(symbol("name"), string(`CARROT:${MAKER}`)),
          pair(symbol("symbol"), string("CARROT")),
        ]),
      ),
    ]),
  ]);
  const { called, function: name, ...made } = MADE;
  expect([called, name]).toEqual([FACTORY, "deploy"]);
  await tellLife(page, token, [{ ...made, source: USER, code: "token" }]);
  await page.goto(`/contract/${token}`);

  const setUp = fact(page, "Set up by");
  await expect(setUp).toContainText("on Jul 1, 2024, which anybody could do");
  await expect(setUp.locator(`[data-address="${USER}"]`)).toBeVisible();
  await expect(page.getByText("Made by")).toHaveCount(0);
  // the network gives all of them the same
  await expect(fact(page, "Code changed")).toHaveCount(0);

  await page.getByRole("tab", { name: "History" }).click();
  await expect(row(page, 1)).toContainText(/^Set up/);
});

test("code that another contract keeps is not said to be unchanged", async ({
  page,
}) => {
  await keepInLedger(page, [
    instance(CONTRACT, lentBy(contractAddress(LENDER), "v1")),
    kept(LENDER, tagged("v1"), xdr.ScVal.scvBytes(bytesOf(FIRST))),
  ]);
  await tellLife(page, CONTRACT, [{ ...MADE, code: `${LENDER}:v1` }]);
  await page.goto(PAGE);

  await expect(fact(page, "Code changed")).toContainText(
    "Not knownanother contract keeps its code",
  );
  await expect(fact(page, "Made by")).toContainText("on Jul 1, 2024");
});

test("the history tells everything that happened, a page at a time", async ({
  page,
}) => {
  const routine = Array.from({ length: LIFE_PAGE }, (_, index) =>
    extendedIn(980 - index),
  );
  await tellLife(page, CONTRACT, [...routine, ...STORY]);
  await page.goto(PAGE);
  await page.getByRole("link", { name: "Full history" }).click();
  await expect(page).toHaveURL(HISTORY);

  await expect(page.getByText("Complete up to ledger 990,")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(1 + LIFE_PAGE);
  await expect(row(page, 1)).toContainText(/^Life extended.*calledlendactive/);
  await expect(choice(page, /^All/)).toHaveText("All 25");
  await expect(choice(page, /^Code/)).toHaveText("Code changes 2");

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByLabel("Page 2")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);
  const [, changed, restored, , made] = STORY.map((_, index) =>
    row(page, index + 1),
  );
  await expect(changed).toContainText(
    /^Code changed.*calledupgradenew code 03030303\.\.\.03030303/,
  );
  await expect(changed.locator("time").locator("..")).toHaveAttribute(
    "href",
    linkOf(STORY[1]),
  );
  // as long as it was from the day on which it was brought back
  await expect(restored).toContainText(/^Brought back.*active for ~7 days/);
  await expect(made).toContainText(
    /^MadeFarm.*called.*Farm factory.*deployactive for ~7 days/,
  );
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
});

test("the changes of code can be read without the routine around them", async ({
  page,
}) => {
  const routine = Array.from({ length: 3 * LIFE_PAGE }, (_, index) =>
    extendedIn(980 - index),
  );
  const asked = await tellLife(page, CONTRACT, [...routine, ...STORY]);
  await page.goto(PAGE);
  await fact(page, "Code changed").getByRole("link", { name: "Twice" }).click();

  await expect(page).toHaveURL(`${HISTORY}&show=code-changes`);
  await expect(page.getByRole("row")).toHaveCount(3);
  await expect(row(page, 1)).toContainText(/new code 03030303/);
  await expect(row(page, 2)).toContainText(/new code 02020202/);
  await expect(choice(page, /^Code/)).toHaveAttribute("aria-current", "true");
  expect(asked.some((search) => search.includes("what=changed"))).toBe(true);

  await choice(page, /^All/).click();
  await expect(page).toHaveURL(HISTORY);
  await expect(page.getByRole("row")).toHaveCount(1 + LIFE_PAGE);
  await expect(choice(page, /^All/)).toHaveAttribute("aria-current", "true");
});

// made in a real ledger, which the archive has
const YOUNG = {
  contract: "CCB3GJQG3PLAEJ6M2C5DKSPDWXTN47WSSWVPR4FEEFFCZTDEPA24VB7Y",
  maker: "GA3QCDYSE67O6WL6EP5O6MGXQOXBD7E2GNIWNKMJKTBRIXNHIKR2NBVQ",
  code: "34c83ca4bc8bb6c0b37acd483ae23fb6a6087d1c32c19cbe580980bbc44d0d9d",
  ledger: 65_713_487,
};

// what the index has ends before all of these
const INDEXED = { lastLedger: 65_700_000 };
// a real ledger as well, but none of these contracts was in it
const LEADS_NOWHERE = 65_811_709;

const isYoung = (page: Page, lastWritten = YOUNG.ledger) =>
  keepInLedger(page, [instance(YOUNG.contract, ownCode(bytesOf(YOUNG.code)))], {
    latestLedger: 65_900_000,
    liveUntilLedgerSeq: 67_787_086,
    lastModifiedLedgerSeq: lastWritten,
  });

/** The contract runs code that the index knows nothing about. */
const isChangedSince = (page: Page) =>
  runs(page, FIRST, {
    latestLedger: 65_900_000,
    liveUntilLedgerSeq: 67_000_000,
    lastModifiedLedgerSeq: LEADS_NOWHERE,
  });

/** Holds back what these would answer until the wait is over. */
async function holdBack(page: Page, patterns: string[]): Promise<() => void> {
  const [isOver, end] = wait();
  for (const pattern of patterns) {
    await page.route(pattern, async (route) => {
      await isOver;
      return route.fallback();
    });
  }
  return end;
}

const breakDown = (route: Route) => route.fulfill({ status: 503 });
const ASKED_FOR_CHANGES = /\/life\?.*what=changed/;
const ASKED_FOR_MORE = /\/life\?.*before=/;

const openHistory = (page: Page) =>
  page.getByRole("tab", { name: "History" }).click();
const tryAgain = (page: Page) =>
  page.getByRole("button", { name: "Try again now" }).click();
const lost = (page: Page) =>
  page.getByText("Could not load what happened since Dec 26, 2026.");
const failuresBehindIt = (page: Page) =>
  page
    .locator('[data-slot="panel"]')
    .filter({ hasText: "Who is behind it" })
    .getByText(/^Could not load/);
const isKnown = (page: Page) => page.getByRole("tabpanel").getByText(/known/);

test("the ledger archive tells who made a contract that the index lacks", async ({
  page,
}) => {
  await isYoung(page);
  await openArchive(page);
  await tellLife(page, YOUNG.contract, [], INDEXED);
  await page.goto(`/contract/${YOUNG.contract}`);

  const maker = fact(page, "Made by");
  await expect(maker).toContainText("on Nov 28, 2026");
  await expect(maker.locator(`[data-address="${YOUNG.maker}"]`)).toBeVisible();
  await expect(fact(page, "Code changed")).toContainText("Never");
  await expect(fact(page, "Stays active for")).toContainText(
    "not extended since it was made",
  );

  await page.getByRole("tab", { name: "History" }).click();
  await expect(page.getByRole("row")).toHaveCount(2);
  await expect(row(page, 1)).toContainText(/^Made.*active for ~\d+ days/);
  await expect(choice(page, /^All/)).toHaveText("All 1");
});

test("a contract that nobody can tell the maker of says since when", async ({
  page,
}) => {
  await isYoung(page, LEADS_NOWHERE);
  await openArchive(page);
  await tellLife(page, YOUNG.contract, [], INDEXED);
  await page.goto(`/contract/${YOUNG.contract}`);

  await expect(fact(page, "Made by")).toContainText(
    "Not known yetmade on or after Dec 26, 2026",
  );
  await expect(fact(page, "Code changed")).toContainText("Not known yet");

  await openHistory(page);
  await expect(
    page.getByText(
      "It was made on or after Dec 26, 2026, not known yet by whom.",
    ),
  ).toBeVisible();
  await expect(page.getByText("No change of its code")).toHaveCount(0);
  await expect(choice(page, /^All/)).toHaveText("All");
});

test("a change that the index lacks shows in what the contract runs", async ({
  page,
}) => {
  await isChangedSince(page);
  await openArchive(page);
  await tellLife(page, CONTRACT, STORY, INDEXED); // ends with the third code
  await page.goto(PAGE);

  await expect(fact(page, "Code changed")).toContainText(
    "At least 3 timessince Dec 26, 2026, not known yet by whom",
  );
  await openHistory(page);
  await expect(
    page.getByText(
      "Its code was changed since Dec 26, 2026, not known yet by whom.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);
  await expect(choice(page, /^All/)).toHaveText("All");
});

test("a new contract that the archive gives no answer about can be asked for again", async ({
  page,
}) => {
  await isYoung(page); // and the archive is out of reach
  await tellLife(page, YOUNG.contract, [], INDEXED);
  await page.goto(`/contract/${YOUNG.contract}`);

  const maker = fact(page, "Made by");
  await expect(maker).toContainText(
    "Could not load who made it and whether its code changed.",
  );
  // once for both
  await expect(failuresBehindIt(page)).toHaveCount(1);
  await expect(fact(page, "Code changed")).toContainText("Not loaded");
  await expect(isKnown(page)).toHaveCount(0);

  await openHistory(page);
  await expect(lost(page)).toBeVisible();
  await expect(isKnown(page)).toHaveCount(0);
  await expect(choice(page, /^All/)).toHaveText("All");
  await expect(choice(page, /^Code/)).toHaveText("Code changes");

  await openArchive(page);
  await tryAgain(page);
  await expect(row(page, 1)).toContainText(/^Made/);
  await expect(lost(page)).toHaveCount(0);
  await expect(choice(page, /^All/)).toHaveText("All 1");
  await page.getByRole("tab", { name: "Details" }).click();
  await expect(maker.locator(`[data-address="${YOUNG.maker}"]`)).toBeVisible();
  await expect(fact(page, "Code changed")).toContainText("Never");
});

test("what the index knows stays where the archive gives no answer", async ({
  page,
}) => {
  await isChangedSince(page);
  await tellLife(page, CONTRACT, STORY, INDEXED);
  await page.goto(PAGE);

  await expect(fact(page, "Made by")).toContainText(/Farm.*on Jul 1, 2024/);
  await expect(fact(page, "Code changed")).toContainText(
    "At least 3 timesCould not load who did it last.",
  );
  await expect(failuresBehindIt(page)).toHaveCount(1);

  await openHistory(page);
  await expect(lost(page)).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);
  await expect(choice(page, /^All/)).toHaveText("All");
  await expect(choice(page, /^Code/)).toHaveText("Code changes");
});

for (const width of [320, 390, 820, 1280]) {
  for (const { about, contract, events, keep } of [
    {
      about: "new contract",
      contract: YOUNG.contract,
      events: [],
      keep: isYoung,
    },
    {
      about: "new code",
      contract: CONTRACT,
      events: STORY,
      keep: isChangedSince,
    },
  ]) {
    test(`nothing moves at ${width}px when the archive fails to tell of ${about}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await keep(page);
      await tellLife(page, contract, events, INDEXED);
      const answer = await holdBack(page, [LEDGER_ARCHIVE]);
      await page.goto(`/contract/${contract}`);
      const waiting = fact(page, "Code changed").locator(
        '[data-slot="skeleton"]',
      );
      await expect(waiting).toHaveCount(2);
      await expect(page.getByText("What people call")).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const places = () =>
        page
          .locator("main :is(h2, dt)")
          .evaluateAll((labels) =>
            labels.map((label) => label.getBoundingClientRect().top),
          );
      const before = await places();
      answer();
      await expect(failuresBehindIt(page)).toHaveCount(1);
      expect(await places()).toEqual(before);
    });
  }
}

test("a history says when nobody could tell whether the code changed since", async ({
  page,
}) => {
  await runs(page, THIRD, { lastModifiedLedgerSeq: 995 });
  await tellLife(page, CONTRACT, STORY);
  await page.route(ASKED_FOR_CHANGES, breakDown);
  await page.goto(HISTORY);
  await expect(lost(page)).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);
  await expect(choice(page, /^All/)).toHaveText("All");

  await choice(page, /^Code/).click();
  await expect(
    page.getByText("Could not load this part of its history."),
  ).toBeVisible();
  await choice(page, /^All/).click();
  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);

  await page.unroute(ASKED_FOR_CHANGES);
  await tryAgain(page);
  await expect(lost(page)).toHaveCount(0);
  await expect(choice(page, /^All/)).toHaveText("All 5");
});

test("a new contract is not said to have no history when only its changes are lost", async ({
  page,
}) => {
  await isYoung(page);
  await openArchive(page);
  await tellLife(page, YOUNG.contract, [], INDEXED);
  await page.route(ASKED_FOR_CHANGES, breakDown);
  await page.goto(`/contract/${YOUNG.contract}?tab=history`);
  await expect(lost(page)).toBeVisible();
  await expect(isKnown(page)).toHaveCount(0);

  await page.unroute(ASKED_FOR_CHANGES);
  await tryAgain(page);
  await expect(row(page, 1)).toContainText(/^Made/);
  await expect(lost(page)).toHaveCount(0);
});

test("one that nobody wrote since lacks nothing, whatever could not be loaded", async ({
  page,
}) => {
  await tellLife(page, CONTRACT, STORY);
  await page.route(ASKED_FOR_CHANGES, breakDown);
  await page.goto(HISTORY);

  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);
  await expect(choice(page, /^All/)).toHaveText("All 5");
  await expect(lost(page)).toHaveCount(0);
});

test("a contract that was written since the index ended is not said to be unchanged", async ({
  page,
}) => {
  const asked: string[] = [];
  await page.route(LEDGER_ARCHIVE, (route) => {
    asked.push(route.request().url());
    return route.abort();
  });
  await runs(page, FIRST, { lastModifiedLedgerSeq: 995 });
  await tellLife(page, CONTRACT, [MADE]);
  await page.goto(PAGE);

  await expect(fact(page, "Code changed")).toContainText(
    "No change known up to Dec 26, 2026it runs the code it was made with",
  );
  await openHistory(page);
  await expect(page.getByRole("row")).toHaveCount(2);
  await choice(page, /^Code/).click();
  await expect(
    page.getByText("No change of its code is known up to Dec 26, 2026."),
  ).toBeVisible();
  expect(asked).toEqual([]);
});

test("the number of changes says how far it counts when there can be more", async ({
  page,
}) => {
  await runs(page, THIRD, { lastModifiedLedgerSeq: 995 });
  await tellLife(page, CONTRACT, STORY);
  await page.goto(PAGE);

  await expect(fact(page, "Code changed")).toContainText(
    /Twice up to Dec 26, 2026last .* ago by/,
  );
});

test("what the index knows does not wait for the archive", async ({ page }) => {
  await isChangedSince(page);
  await openArchive(page);
  const answer = await holdBack(page, [LEDGER_ARCHIVE]);
  await tellLife(page, CONTRACT, STORY, INDEXED);
  await page.goto(PAGE);

  const changed = fact(page, "Code changed");
  await expect(fact(page, "Made by")).toContainText(/Farm.*on Jul 1, 2024/);
  await expect(fact(page, "Stays active for")).toContainText("given more time");
  await expect(changed.locator('[data-slot="skeleton"]').first()).toBeVisible();
  answer();
  await expect(changed).toContainText("At least 3 times");
});

test("one grey row stands above the known ones until the newer one is there", async ({
  page,
}) => {
  await isYoung(page);
  await openArchive(page);
  const answer = await holdBack(page, [LEDGER_ARCHIVE]);
  // without its beginning, which is what the archive is asked for
  const known = [extendedIn(880), extendedIn(870)];
  await tellLife(page, YOUNG.contract, known, INDEXED);
  await page.goto(`/contract/${YOUNG.contract}?tab=history`);

  const rows = page.getByRole("row");
  await expect(rows).toHaveCount(2 + known.length);
  const grey = row(page, 1).locator('[data-slot="skeleton"]');
  await expect(grey.first()).toBeVisible();
  const newest = await row(page, 2).elementHandle();
  answer();
  await expect(row(page, 1)).toContainText(/^Made/);
  await expect(rows).toHaveCount(2 + known.length);
  // it was not taken away in between
  expect(await newest!.evaluate((element) => element.isConnected)).toBe(true);
});

test("the rows of the index stay when the contract itself comes later", async ({
  page,
}) => {
  await isChangedSince(page);
  await holdBack(page, [LEDGER_ARCHIVE]);
  const answer = await holdBack(page, RPC_PROVIDERS);
  await tellLife(page, CONTRACT, STORY, INDEXED);
  await page.goto(HISTORY);

  const rows = page.getByRole("row");
  await expect(rows).toHaveCount(1 + STORY.length);
  await expect(choice(page, /^All/)).toHaveText("All 5");
  const newest = await row(page, 1).elementHandle();
  answer();
  await expect(rows).toHaveCount(2 + STORY.length);
  expect(await newest!.evaluate((element) => element.isConnected)).toBe(true);
});

for (const { about, lastWritten } of [
  { about: "the archive tells it as well", lastWritten: YOUNG.ledger },
  { about: "the archive leads nowhere", lastWritten: 65_720_000 },
]) {
  test(`what the index learns between two answers is told once: ${about}`, async ({
    page,
  }) => {
    await isYoung(page, lastWritten);
    await openArchive(page);
    // so it answers when it is asked for the changes
    await tellLife(page, YOUNG.contract, [], INDEXED);
    const made = {
      ...MADE,
      ledger: YOUNG.ledger,
      source: YOUNG.maker,
      code: YOUNG.code,
      hash: hashIn(YOUNG.ledger),
    };
    await page.route(/\/life\?limit=\d+$/, (route) =>
      route.fulfill({
        json: {
          first_ledger: 2,
          last_ledger: 65_720_000,
          last_closed_at: "2026-12-28T12:00:00Z",
          events: [made],
          made,
          counts: { created: 1, changed: 0, restored: 0, extended: 0 },
        },
      }),
    );
    await page.goto(`/contract/${YOUNG.contract}?tab=history`);

    await expect(row(page, 1)).toContainText(/^Made/);
    await expect(choice(page, /^All/)).toHaveText("All 1");
    await expect(page.getByRole("row")).toHaveCount(2);
    await expect(page.getByText(/not known yet/)).toHaveCount(0);
  });
}

test("time that a contract got since the index ended is of no known kind", async ({
  page,
}) => {
  await runs(page, THIRD, { liveUntilLedgerSeq: 2500 });
  await tellLife(page, CONTRACT, STORY);
  await page.goto(PAGE);

  await expect(fact(page, "Stays active for")).toContainText(
    "until ledger 2,500given more time since Dec 26, 2026",
  );
});

test("a page of the history that could not be loaded leaves the way back", async ({
  page,
}) => {
  const routine = Array.from({ length: LIFE_PAGE }, (_, index) =>
    extendedIn(980 - index),
  );
  await tellLife(page, CONTRACT, [...routine, ...STORY]);
  await page.route(ASKED_FOR_MORE, breakDown);
  await page.goto(HISTORY);
  await expect(page.getByRole("row")).toHaveCount(1 + LIFE_PAGE);

  const next = page.getByRole("button", { name: "Next page" });
  const failed = page.getByText("Could not load this part of its history.");
  await next.click();
  await expect(failed).toBeVisible();
  await expect(page.getByLabel("Page 2")).toBeVisible();
  await expect(page.getByText("Complete up to ledger 990,")).toBeVisible();
  await expect(choice(page, /^All/)).toHaveText("All 25");
  await expect(next).toBeDisabled();

  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByRole("row")).toHaveCount(1 + LIFE_PAGE);

  await next.click();
  await expect(failed).toBeVisible();
  await page.unroute(ASKED_FOR_MORE);
  await tryAgain(page);
  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);
});

test("without an answer of the index the rest stays, and it can be asked again", async ({
  page,
}) => {
  await page.goto(PAGE);
  const [maker, changed] = [fact(page, "Made by"), fact(page, "Code changed")];
  await expect(maker).toContainText(
    "Could not load who made it and whether its code changed.",
  );
  await expect(changed).toContainText("Not loaded");
  const life = fact(page, "Stays active for");
  await expect(life).toContainText("until ledger 2,000");
  await expect(life).toContainText("Could not load who keeps it");
  await expect(fact(page, "Runs")).toContainText("its own WebAssembly code");

  await tellLife(page, CONTRACT, STORY);
  await maker.getByRole("button", { name: "Try again now" }).click();
  await expect(maker).toContainText("Farm");
  await expect(changed).toContainText("Twice");
  await life.getByRole("button", { name: "Try again now" }).click();
  await expect(life).toContainText(/extended .* ago by/);
});

test("a history that could not be loaded can be asked for again", async ({
  page,
}) => {
  await page.goto(HISTORY);
  const lost = page.getByText("Could not load the history of this contract");
  await expect(lost).toBeVisible();

  await tellLife(page, CONTRACT, STORY);
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(page.getByRole("row")).toHaveCount(1 + STORY.length);
  await expect(lost).toHaveCount(0);
});

test("a contract that the public servers lost is still known", async ({
  page,
}) => {
  await keepInLedger(page, []);
  await tellLife(page, CONTRACT, STORY);
  await page.goto(PAGE);

  await expect(
    page.getByRole("heading", {
      name: "The public servers do not have this contract now",
    }),
  ).toBeVisible();
  await expect(page.getByRole("main")).toContainText(
    /It was made on Jul 1, 2024 by .*Farm.*\. What it holds/,
  );
  await expect(page.getByText("There is no contract")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
});

test("an address that never had a contract is told from one not asked about", async ({
  page,
}) => {
  await keepInLedger(page, []);
  await page.goto(PAGE);
  const none = page.getByRole("heading", {
    name: "There is no contract at this address",
  });
  const unsure = page.getByText("Could not load whether there was one before");
  await expect(none).toBeVisible();
  await expect(unsure).toBeVisible();

  await tellLife(page, CONTRACT, []);
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(unsure).toHaveCount(0);
  await expect(none).toBeVisible();
});

for (const width of [320, 390, 1280]) {
  test(`the history does not move when it arrives at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await tellLife(page, CONTRACT, STORY);
    const [isAnswered, answer] = wait();
    await page.route(INDEXER, async (route) => {
      await isAnswered;
      return route.fallback();
    });
    await page.goto(HISTORY);
    const table = page.getByRole("tabpanel").locator("table");
    const top = async () => (await table.boundingBox())!.y;
    await expect(table).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const before = await top();
    answer();
    await expect(page.getByRole("row").last()).toContainText("Farm");
    expect(await top()).toBe(before);
  });
}

for (const width of [320, 390, 768]) {
  test(`a history of long names fits a screen of ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const name = "The Association of People Who Keep the Keys of Contracts";
    await labelWith(page, {
      names: [USER, MAKER, FACTORY].map((address) => ({
        address,
        name,
        kind: "service",
        source: "https://farm.example",
      })),
    });
    const longest = "upgrade_to_the_newest_version_ok";
    await tellLife(
      page,
      CONTRACT,
      STORY.map((event) =>
        event.called === undefined
          ? event
          : { ...event, called: FACTORY, function: longest, deployer: USER },
      ),
    );
    await page.goto(PAGE);
    await expect(fact(page, "Made by")).toContainText("Jul 1, 2024");
    expect(await sideways(page)).toEqual([]);

    await page.goto(HISTORY);
    await expect(page.getByRole("row").last()).toContainText(longest);
    expect(await sideways(page)).toEqual([]);
  });
}

test("a page of another network has no history of a contract", async ({
  page,
}) => {
  const asked: string[] = [];
  await page.route(INDEXER, (route) => {
    asked.push(route.request().url());
    return route.abort();
  });
  await keepInLedger(page, [instance(CONTRACT, ownCode(bytesOf(FIRST)))], {
    providers: ["https://soroban-testnet.stellar.org/**"],
  });
  await page.goto(`${HISTORY}&network=testnet`);

  await expect(fact(page, "Last updated ledger")).toContainText("900");
  await expect(page.getByRole("tab", { name: "History" })).toHaveCount(0);
  await expect(page.getByText("Made by")).toHaveCount(0);
  expect(asked).toEqual([]);
});
