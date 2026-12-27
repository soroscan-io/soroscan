import { expect, test, type Page } from "@playwright/test";
import { StrKey } from "@stellar/stellar-sdk/base";
import {
  activityOf,
  blockLiveHosts,
  comeBackAfter,
  INDEXER,
  labelWith,
  sideways,
  wait,
  type CalledContract,
  type Period,
} from "./hermetic";

/** A well-formed address for each number. */
const contractOf = (seed: number) =>
  StrKey.encodeContract(new Uint8Array(32).fill(seed));

const KALE = "CDL74RF5BLYR2YBLCCI7F5FB6TPSCLKEJUBSD2RSVWZ4YHF3VMFAIGWA";
const ALL_OF_KALE = [
  KALE,
  "CBGSBKYMYO6OMGHQXXNOBRGVUDFUDVC2XLC3SXON5R2SNXILR7XCKKY3",
  "CCISQHV7UC3NZQ5WGADCNDYCG4FRWNKPISEGPLKADC3FFYEBG7QYIPRO",
  "CD4GFK2QTDSRDMWX375D5LU55CMY2HUNPFYIZLXASHLEUBDBIVG6SFT4",
];
const [SWAP, FRESH, LENDER, STEADY, AWAKE, FADING, REPORTED] = [
  1, 2, 3, 4, 5, 6, 7,
].map(contractOf);

const LABELS = {
  names: [
    {
      address: SWAP,
      name: "Swap router",
      kind: "service",
      source: "https://github.com/soroscan-io/address-labels",
    },
  ],
};

// long enough for every list to begin with a part of it
const CALLED: CalledContract[] = [
  { contract: KALE, name: "harvest", calls: 90_000, before: 60_000 },
  { contract: SWAP, name: "swap", calls: 4500, before: 3000 },
  {
    contract: FRESH,
    name: "mint",
    calls: 1500,
    before: 0,
    firstCalledAt: "2026-12-25T23:20:00Z",
  },
  { contract: LENDER, name: "borrow", calls: 600, before: 4 },
  { contract: STEADY, name: "set_price", calls: 300, before: 300 },
  { contract: AWAKE, name: "vote", calls: 300, before: 0 },
  { contract: FADING, name: "burn", calls: 300, before: 18_000 },
  ...Array.from({ length: 10 }, (_, index) => ({
    contract: contractOf(100 + index),
    name: "transfer",
    calls: 300,
    before: 100,
  })),
  ...Array.from({ length: 10 }, (_, index) => ({
    contract: contractOf(200 + index),
    name: "transfer",
    calls: 300,
    before: 0,
    firstCalledAt: "2026-12-25T20:20:00Z",
  })),
];

/** Lets the index answer, and keeps what it was asked. */
async function serve(
  page: Page,
  answerTo: (period: Period) => object | Promise<object>,
): Promise<string[]> {
  const asked: string[] = [];
  await page.route(INDEXER, async (route) => {
    const { pathname, search, searchParams } = new URL(route.request().url());
    asked.push(pathname + search);
    const answer = await answerTo(searchParams.get("period") as Period);
    await route.fulfill({ json: answer });
  });
  return asked;
}

const ordinary = (period: Period) => activityOf(period, CALLED);

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await page.clock.install({ time: new Date("2026-12-26T19:20:00Z") });
  await labelWith(page, LABELS);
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

const bars = (page: Page) => page.getByRole("slider");
const waiting = (page: Page) => page.locator("main [aria-busy=true]");

test("says which contracts are used the most, are rising and are new", async ({
  page,
}) => {
  const asked = await serve(page, ordinary);
  await page.goto("/contracts");

  await expect(
    page.getByRole("heading", { level: 1, name: "Contracts" }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Most used contracts on Stellar - Soroscan");
  await expect(stat(page, "Calls")).toHaveText(
    "Calls103,500+26%on the day before-39%without KALE",
  );
  await expect(stat(page, "Contracts called")).toContainText("27");
  await expect(stat(page, "New contracts")).toContainText(
    "11called for the first time",
  );
  await expect(stat(page, "KALE farming")).toContainText("87%of all calls");

  const used = panel(page, "Most used").getByRole("row");
  for (const [index, name] of [
    `${KALE} harvest +50% 90,000`,
    "Swap router swap +50% 4,500",
    `${FRESH} mint New 1,500`,
    `${LENDER} borrow 150x 600`,
    `${STEADY} set_price 0% 300`,
    `${AWAKE} vote none before 300`,
    `${FADING} burn -98% 300`,
  ].entries()) {
    await expect(used.nth(index + 1)).toHaveAccessibleName(name);
  }
  await expect(panel(page, "Rising").getByRole("row").nth(2)).toContainText(
    /Swap router.*swap.*\+1,500.*\+50%/,
  );
  await expect(panel(page, "New").getByRole("row").nth(1)).toContainText(
    /mint.*1,500.*first 20h ago/,
  );
  expect(asked).toEqual(["/contracts/activity?period=day"]);

  await used.getByRole("link", { name: "Swap router" }).click();
  await expect(page).toHaveURL(`/contract/${SWAP}`);
});

for (const [path, tab, chart, newest] of [
  ["", "24 hours", "Calls per hour over the last 24 hours", "18:00 to 19:00"],
  ["/", "24 hours", "Calls per hour over the last 24 hours", "18:00 to 19:00"],
  ["?tab=7d", "7 days", "Calls per day over the last 7 days", "Fri, Dec 25"],
  ["?tab=30d", "30 days", "Calls per day over the last 30 days", "Fri, Dec 25"],
  ["?tab=1y", "1 year", "Calls per week over the last year", "Dec 19, 2026"],
  ["?tab=9d", "24 hours", "Calls per hour over the last 24 hours", "19:00"],
]) {
  test(`/contracts${path} opens the last ${tab}`, async ({ page }) => {
    await serve(page, ordinary);
    await page.goto(`/contracts${path}`);
    await expect(page.getByRole("tab", { name: tab })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(bars(page)).toHaveAccessibleName(chart);
    await expect(bars(page)).toHaveAttribute(
      "aria-valuetext",
      new RegExp(`^[\\d,]+ calls, .*${newest}$`),
    );
  });
}

test("another period has its own address, and keeps the numbers until its own are there", async ({
  page,
}) => {
  const [isCounted, count] = wait();
  await serve(page, async (period) => {
    if (period === "month") {
      await isCounted;
    }
    return ordinary(period);
  });
  await page.goto("/contracts");
  await expect(stat(page, "Calls")).toContainText("103,500");

  await page.getByRole("tab", { name: "30 days" }).click();
  await expect(page).toHaveURL("/contracts?tab=30d");
  await expect(waiting(page)).toContainText("103,500+26%on the day before");
  await expect(waiting(page)).toHaveCSS("opacity", "0.6");
  await expect(bars(page)).toHaveAccessibleName(
    "Calls per hour over the last 24 hours",
  );

  count();
  await expect(stat(page, "Calls")).toContainText(
    "3,105,000+26%on the month before",
  );
  await expect(waiting(page)).toHaveCount(0);
  await expect(bars(page)).toHaveAccessibleName(
    "Calls per day over the last 30 days",
  );

  await page.getByRole("tab", { name: "24 hours" }).click();
  await expect(page).toHaveURL("/contracts");
  await expect(stat(page, "Calls")).toContainText("103,500");
});

test("KALE can be left out, and everything is counted anew", async ({
  page,
}) => {
  await serve(page, ordinary);
  await page.goto("/contracts");
  await expect(page.getByText("Peak 8,280")).toBeVisible();
  const kale = stat(page, "KALE farming");
  await kale.getByRole("button", { name: "Leave it out" }).press("Enter");

  await expect(page).toHaveURL("/contracts?kale=out");
  await expect(kale).toContainText("Left out87% of all calls");
  await expect(stat(page, "Calls")).toHaveText(
    "Calls13,500-39%on the day before+26%with KALE",
  );
  await expect(stat(page, "Contracts called")).toContainText("26");
  await expect(page.getByText("Peak 1,080")).toBeVisible();
  await expect(bars(page)).toHaveAttribute("aria-valuetext", /^1,080 calls/);
  await expect(page.locator(`main a[href="/contract/${KALE}"]`)).toHaveCount(0);
  await expect(panel(page, "Most used").getByRole("row").nth(1)).toContainText(
    "Swap router",
  );

  // it stays out in every other period
  await page.getByRole("tab", { name: "7 days" }).click();
  await expect(stat(page, "Calls")).toContainText("94,500");
  await page.reload();
  await expect(stat(page, "Calls")).toContainText("94,500");

  const again = kale.getByRole("button", { name: "Show it again" });
  await again.press("Enter");
  await expect(page).toHaveURL("/contracts?tab=7d");
  await expect(stat(page, "Calls")).toContainText("724,500");
  await expect(
    kale.getByRole("button", { name: "Leave it out" }),
  ).toBeFocused();
});

test("every contract of KALE is left out, also one that nobody calls any more", async ({
  page,
}) => {
  await serve(page, (period) =>
    activityOf(period, [
      { contract: SWAP, name: "swap", calls: 300, before: 200 },
      ...ALL_OF_KALE.map((contract, index) => ({
        contract,
        name: "work",
        calls: index * 1000,
        before: 700,
      })),
    ]),
  );
  await page.goto("/contracts?kale=out");
  await expect(stat(page, "Calls")).toHaveText(
    "Calls300+50%on the day before+110%with KALE",
  );
  await expect(stat(page, "Contracts called")).toContainText("1");
  // the names of the columns are a row as well
  await expect(panel(page, "Most used").getByRole("row")).toHaveCount(2);
});

test("only what was called before is compared", async ({ page }) => {
  let before = 0;
  await serve(page, (period) =>
    activityOf(period, [
      { contract: KALE, name: "harvest", calls: 900, before },
      { contract: SWAP, name: "swap", calls: 100, before: 0 },
    ]),
  );
  await page.goto("/contracts");
  await expect(stat(page, "Calls")).toHaveText(
    "Calls1,000after nonethe day before",
  );
  before = 500;
  await page.reload();
  await expect(stat(page, "Calls")).toHaveText(
    "Calls1,000+100%on the day before",
  );
});

test("the switch for KALE is no step on the way back", async ({ page }) => {
  await serve(page, ordinary);
  await page.goto("/secret-key");
  await page.getByRole("link", { name: "Contracts" }).click();
  for (const name of ["Leave it out", "Show it again", "Leave it out"]) {
    await page.getByRole("button", { name }).click();
  }
  await expect(page).toHaveURL("/contracts?kale=out");
  await page.goBack();
  await expect(page).toHaveURL("/secret-key");
});

test("nobody is asked about KALE where it was not called", async ({ page }) => {
  await serve(page, (period) => activityOf(period, CALLED.slice(1)));
  await page.goto("/contracts?kale=out");
  await expect(stat(page, "Calls")).toContainText("13,500");
  await expect(page.getByText("KALE")).toHaveCount(0);
});

test("a list shows the rest, and leads the keyboard there", async ({
  page,
}) => {
  await serve(page, ordinary);
  await page.goto("/contracts");
  for (const [title, shown, all] of [
    ["Most used", 20, 27],
    ["Rising", 8, 14],
    ["New", 8, 11],
  ] as const) {
    const list = panel(page, title);
    // the names of the columns are a row as well
    await expect(list.getByRole("row")).toHaveCount(1 + shown);
    await list
      .getByRole("button", { name: `Show ${all - shown} more` })
      .press("Enter");
    await expect(list.getByRole("row")).toHaveCount(1 + all);
    await expect(list.getByRole("button", { name: "more" })).toHaveCount(0);

    const next = list.getByRole("row").nth(1 + shown);
    await expect(next).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(next.getByRole("link")).toBeFocused();
  }
});

test("an open list can be closed, and leaves the reader at its end", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let [isCounted, count] = wait();
  await serve(page, async (period) => {
    await isCounted;
    return ordinary(period);
  });
  count();
  await page.goto("/contracts");
  const list = panel(page, "Most used");
  await list.getByRole("button", { name: "Show 19 more" }).click();
  await expect(list.getByRole("row")).toHaveCount(1 + 27);

  // a long list takes its room before it is there, or the place would be lost
  [isCounted, count] = wait();
  await page.reload();
  await expect(list.getByRole("row")).toHaveCount(1 + 100);
  count();
  await expect(list.getByRole("row")).toHaveCount(1 + 27);

  await list.getByRole("button", { name: "Show fewer" }).click();
  await expect(list.getByRole("row")).toHaveCount(1 + 8);
  await expect(
    list.getByRole("button", { name: "Show 19 more" }),
  ).toBeInViewport();
  await page.reload();
  await expect(list.getByRole("row")).toHaveCount(1 + 8);
});

test("the longest list begins short where the others stand below it", async ({
  page,
}) => {
  await serve(page, ordinary);
  await page.goto("/contracts");
  for (const [width, shown] of [
    [1024, 20],
    [1023, 8],
    [390, 8],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(panel(page, "Most used").getByRole("row")).toHaveCount(
      1 + shown,
    );
  }
});

test("whoever comes back from a contract finds the open list and the place", async ({
  page,
}) => {
  const others = Array.from({ length: 73 }, (_, index) => ({
    contract: contractOf(20 + index),
    name: "swap",
    calls: 60,
    before: 60,
  }));
  await serve(page, (period) => activityOf(period, [...CALLED, ...others]));
  await page.goto("/contracts");
  const list = panel(page, "Most used");
  await list.getByRole("button", { name: "Show 80 more" }).click();
  // the list stays open in another period, whose entry replaces this one
  await page.getByRole("tab", { name: "7 days" }).click();
  await expect(waiting(page)).toHaveCount(0);
  const last = list.getByRole("row").nth(100);
  await last.getByRole("link").click();
  await expect(page).toHaveURL(/\/contract\//);
  await expect(list).toHaveCount(0);
  await page.clock.fastForward("00:10:00");

  await page.goBack();
  await expect(list.getByRole("row")).toHaveCount(1 + 100);
  await expect(last).toBeInViewport();
});

test("a bar answers for the pointer and for the keys", async ({ page }) => {
  await serve(page, ordinary);
  await page.goto("/contracts");
  const chart = bars(page);
  await expect(chart).toHaveAttribute(
    "aria-valuetext",
    "8,280 calls, Dec 26, 18:00 to 19:00",
  );
  await expect(chart).toHaveText("");

  await chart.focus();
  for (const [key, text] of [
    ["Home", "345 callsDec 25, 19:00 to 20:00"],
    ["ArrowLeft", "345 callsDec 25, 19:00 to 20:00"],
    ["ArrowRight", "690 callsDec 25, 20:00 to 21:00"],
    ["End", "8,280 callsDec 26, 18:00 to 19:00"],
  ]) {
    await page.keyboard.press(key);
    await expect(chart).toHaveText(text);
  }
  await page.keyboard.press("Tab");
  await expect(chart).toHaveText("");

  await chart.hover({ position: { x: 2, y: 5 } });
  await expect(chart).toHaveText("345 callsDec 25, 19:00 to 20:00");
  await page.mouse.move(0, 0);
  await expect(chart).toHaveText("");
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a bar that was tapped keeps its number", async ({ page }) => {
    await serve(page, ordinary);
    await page.goto("/contracts?tab=7d");
    await bars(page).tap({ position: { x: 2, y: 5 } });
    // the finger covers it, so it has to stay once that is lifted
    await page.waitForTimeout(400);
    await expect(bars(page)).toHaveText("25,875 callsSat, Dec 19");
  });
});

for (const [problem, broken] of [
  ["no answer", { status: 503, json: { error: "try again later" } }],
  [
    "an answer with a hole in it",
    { json: { ...ordinary("month"), busiest: [{ contract: KALE }] } },
  ],
] as const) {
  test(`${problem} is no half page, and only one period without numbers`, async ({
    page,
  }) => {
    let isBroken = true;
    await serve(page, ordinary);
    await page.route(INDEXER, (route) =>
      isBroken && route.request().url().endsWith("month")
        ? route.fulfill(broken)
        : route.fallback(),
    );
    await page.goto("/contracts?tab=30d");
    await expect(
      page.getByRole("heading", {
        name: "Could not load the calls of contracts",
      }),
    ).toBeVisible();
    await expect(
      page.getByText("Soroscan counts this itself, and its server gave no"),
    ).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);

    await page.getByRole("tab", { name: "24 hours" }).click();
    await expect(stat(page, "Calls")).toContainText("103,500");
    await page.getByRole("tab", { name: "30 days" }).click();
    const again = page.getByRole("button", { name: "Try again now" });
    await expect(again).toBeVisible();
    isBroken = false;
    await again.click();
    await expect(stat(page, "Calls")).toContainText("3,105,000");
  });
}

test("a count that failed is left alone for a moment", async ({ page }) => {
  let asked = 0;
  let isBroken = true;
  await page.route(INDEXER, (route) => {
    asked += 1;
    return route.fulfill(
      isBroken
        ? { status: 500, json: { error: "internal error" } }
        : { json: ordinary("day") },
    );
  });
  await page.goto("/contracts");
  const again = page.getByRole("button", { name: "Try again now" });
  await expect(again).toBeVisible();
  isBroken = false;
  await again.press("Enter");
  await expect(
    page.getByRole("button", { name: "Trying again" }),
  ).toBeFocused();
  expect(asked).toBe(1);

  await page.clock.runFor(5000);
  await expect(stat(page, "Calls")).toContainText("103,500");
  expect(asked).toBe(2);
});

test("asks again by itself, and a failure takes nothing back", async ({
  page,
}) => {
  const [calls, notLoaded] = [
    stat(page, "Calls"),
    page.getByText("Could not load"),
  ];
  let answer: object | undefined = ordinary("day");
  let asked = 0;
  await page.route(INDEXER, (route) => {
    asked += 1;
    return answer ? route.fulfill({ json: answer }) : route.abort();
  });
  await page.goto("/contracts");
  await expect(calls).toContainText("103,500");

  answer = undefined;
  await page.clock.runFor("05:01");
  await expect.poll(() => asked).toBe(2);
  await expect(calls).toContainText("103,500");
  await expect(notLoaded).toHaveCount(0);

  answer = activityOf("day", CALLED.slice(1));
  await page.clock.runFor("00:31");
  await expect(calls).toContainText("13,500");
});

test("says when calls are missing that should have been counted", async ({
  page,
}) => {
  const late = page.getByText("Counting is running late");
  await serve(page, ordinary);
  await page.goto("/contracts");
  await expect(stat(page, "Calls")).toContainText("103,500");

  // the last hour that was counted ended at 19:00
  await page.clock.fastForward("02:35:00");
  await page.clock.runFor(60_000);
  await expect(late).toHaveCount(0);
  await page.clock.fastForward("00:10:00");
  await page.clock.runFor(60_000);
  await expect(late).toHaveText(
    "Counting is running late: calls of the last 3 hours are missing.",
  );

  // whole days are counted at midnight, and this one is not over
  await page.getByRole("tab", { name: "7 days" }).click();
  await expect(stat(page, "Calls")).toContainText("724,500");
  await expect(late).toHaveCount(0);
});

test("whoever comes back to the tab is told that calls are missing once that is known", async ({
  page,
}) => {
  const late = page.getByText("Counting is running late");
  const [isCounted, count] = wait();
  let isBack = false;
  const asked = await serve(page, async (period) => {
    if (isBack) {
      await isCounted;
    }
    return ordinary(period);
  });
  await page.goto("/contracts");
  await expect(stat(page, "Calls")).toContainText("103,500");

  isBack = true;
  await comeBackAfter(page, "05:00:00");
  await expect.poll(() => asked.length).toBe(2);
  await page.clock.runFor(2000);
  await expect(late).toHaveCount(0);

  count();
  await expect(late).toHaveText(
    "Counting is running late: calls of the last 5 hours are missing.",
  );

  // it stays as long as these numbers do, also when others were asked for
  await page.route(INDEXER, () => {});
  await page.getByRole("tab", { name: "7 days" }).click();
  await expect(waiting(page)).toContainText("103,500");
  await page.clock.runFor(2000);
  await expect(late).toBeVisible();
});

test("says when nobody called anything", async ({ page }) => {
  await serve(page, (period) => activityOf(period, []));
  await page.goto("/contracts?tab=1y");
  await expect(
    page.getByText("Nobody called a contract in the last year."),
  ).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(bars(page)).toHaveCount(0);
});

test("claims nothing about a time that was not counted", async ({ page }) => {
  await serve(page, (period) => {
    const answer = ordinary(period);
    const busiest = answer.busiest.map((entry) => ({
      ...entry,
      calls_before: null,
    }));
    return { ...answer, calls_before: null, busiest, rising: [] };
  });
  await page.goto("/contracts");
  await expect(stat(page, "Calls")).toHaveText(
    "Calls103,500in the last 24 hours",
  );
  await expect(panel(page, "Rising")).toContainText(
    "Not known: the day before was not counted.",
  );
  await expect(
    panel(page, "Most used").getByRole("row").nth(1),
  ).not.toContainText("%");
});

test("what a contract calls itself stays text", async ({ page }) => {
  await serve(page, (period) =>
    activityOf(period, [
      { contract: LENDER, name: "swap\u202Egnp<b>", calls: 300, before: 0 },
      { contract: "javascript:alert(1)", name: "x", calls: 300, before: 0 },
    ]),
  );
  await page.goto("/contracts");
  const used = panel(page, "Most used").getByRole("row");
  await expect(used.nth(1)).toContainText("swap\uFFFDgnp<b>");
  await expect(used.nth(2)).toContainText("java...t(1)");
  await expect(used.nth(2).getByRole("link")).toHaveCount(0);
});

for (const [network, label] of [
  ["testnet", "Testnet"],
  ["futurenet", "Futurenet"],
]) {
  test(`${label} has no count, and leads to the one of Mainnet`, async ({
    page,
  }) => {
    const asked = await serve(page, ordinary);
    await page.goto(`/contracts?network=${network}`);
    await expect(
      page.getByRole("heading", { name: "Calls are counted on Mainnet only" }),
    ).toBeVisible();
    await expect(
      page.getByText(`On ${label} you can look up a contract by its address.`),
    ).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(0);
    const robots = page.locator('meta[name="robots"]');
    await expect(robots).toHaveAttribute("content", "noindex");
    await expect(
      page.getByRole("banner").getByRole("link", { name: "Contracts" }),
    ).toHaveCount(0);
    expect(asked).toEqual([]);

    await page.getByRole("link", { name: "Open this page on Mainnet" }).click();
    await expect(stat(page, "Calls")).toContainText("103,500");
    await expect(robots).toHaveCount(0);
  });
}

for (const width of [320, 390]) {
  test(`fits a screen of ${width}px, whatever is called`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await labelWith(page, {
      names: [{ ...LABELS.names[0], name: "Concentrated liquidity pool of A" }],
      reports: [
        {
          address: REPORTED,
          note: "Takes everything.",
          source: "https://github.com/soroscan-io/address-labels/issues/7",
        },
      ],
    });
    await serve(page, (period) =>
      activityOf(period, [
        { contract: SWAP, name: "swap", calls: 1_877_576, before: 4 },
        {
          contract: REPORTED,
          name: "W".repeat(32),
          calls: 1_600_000,
          before: 0,
          firstCalledAt: "2026-12-25T20:20:00Z",
        },
        ...CALLED,
      ]),
    );
    await page.goto("/contracts");
    await expect(page.getByRole("tab")).toHaveCount(4);
    for (const [name, newest] of [
      ["24 hours", 23],
      ["7 days", 6],
      ["30 days", 29],
      ["1 year", 51],
    ] as const) {
      const tab = page.getByRole("tab", { name });
      await expect(tab).toBeInViewport({ ratio: 1 });
      await tab.click();
      await expect(bars(page)).toHaveAttribute("aria-valuemax", `${newest}`);
      const longest = panel(page, "Most used").getByRole("row").nth(1);
      await longest.scrollIntoViewIfNeeded();
      for (const cell of await longest.getByRole("cell").all()) {
        await expect(cell).toBeInViewport({ ratio: 1 });
      }
      expect(await sideways(page)).toEqual([]);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  });
}

for (const width of [320, 820, 1280]) {
  test(`nothing moves at ${width}px when the numbers arrive, or without KALE`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    // the numbers glide into their places otherwise
    await page.emulateMedia({ reducedMotion: "reduce" });
    const [isCounted, count] = wait();
    await serve(page, async (period) => {
      await isCounted;
      return ordinary(period);
    });
    await page.goto("/contracts");
    const places = () =>
      page.locator("main :is(dt, h2, th, tbody tr)").evaluateAll((elements) =>
        elements.map((element) => {
          const content = document.createRange();
          content.selectNodeContents(element);
          const { left, top } = content.getBoundingClientRect();
          return [Math.round(left), Math.round(top)];
        }),
      );
    await expect(page.getByRole("table")).toHaveCount(3);
    // words get another width with it
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const before = await places();
    count();
    await expect(bars(page)).toBeVisible();
    expect(await places()).toEqual(before);
    await page.getByRole("button", { name: "Leave it out" }).click();
    await expect(page.getByText("Left out")).toBeVisible();
    expect(await places()).toEqual(before);
  });
}

test.describe("west of Greenwich, where a day begins later", () => {
  test.use({ timezoneId: "America/New_York" });

  test("hours are told in the time of the reader, counted days in UTC", async ({
    page,
  }) => {
    await serve(page, ordinary);
    await page.goto("/contracts");
    await expect(bars(page)).toHaveAttribute(
      "aria-valuetext",
      "8,280 calls, Dec 26, 13:00 to 14:00",
    );
    await expect(panel(page, "Calls per hour")).toContainText(
      "15:0018:0021:00Dec 2603:0006:0009:0012:00",
    );

    await page.getByRole("tab", { name: "7 days" }).click();
    await expect(bars(page)).toHaveAttribute("aria-valuetext", /Fri, Dec 25$/);
    await expect(panel(page, "Calls per day")).toContainText(
      "SatSunMonTueWedThuFri",
    );
  });
});

for (const width of [320, 1280]) {
  test(`every bar and every label has its place at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await serve(page, (period) => {
      const answer = ordinary(period);
      const [, , ...rest] = answer.steps;
      return { ...answer, steps: [0, 1, ...rest.map(() => 9_000_000)] };
    });
    await page.goto("/contracts");
    for (const name of ["24 hours", "7 days", "30 days", "1 year"]) {
      await page.getByRole("tab", { name }).click();
      await expect(waiting(page)).toHaveCount(0);
      const { heights, labels, drawing } = await bars(page).evaluate((node) => {
        const boxOf = (element: Element) => {
          const { left, right, height } = element.getBoundingClientRect();
          return { left, right, height };
        };
        const drawn = [...node.querySelectorAll("span > span")];
        const named = [...node.nextElementSibling!.children];
        return {
          heights: drawn.map((bar) => boxOf(bar).height),
          labels: named.map(boxOf).filter(({ height }) => height > 0),
          drawing: boxOf(node),
        };
      });
      // hardly anything is not nothing
      expect(heights[0]).toBe(0);
      expect(heights[1]).toBeGreaterThanOrEqual(1);
      expect(labels.length).toBeGreaterThan(2);
      for (const [index, { left, right }] of labels.entries()) {
        const end = labels[index - 1]?.right ?? drawing.left - 1;
        expect(left).toBeGreaterThan(end);
        expect(right).toBeLessThan(drawing.right + 1);
      }
    }
  });
}

test("the header leads there on every page, and says where you are", async ({
  page,
}) => {
  await serve(page, ordinary);
  await page.goto("/secret-key");
  const link = page.getByRole("banner").getByRole("link", {
    name: "Contracts",
  });
  await expect(link).not.toHaveAttribute("aria-current");
  await link.click();
  await expect(page).toHaveURL("/contracts");
  await expect(link).toHaveAttribute("aria-current", "page");

  // no room beside the search there, and the start page leads to it as well
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(link).toBeHidden();
});
