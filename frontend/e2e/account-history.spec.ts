import { expect, test, type Page, type Route } from "@playwright/test";
import * as xdr from "@stellar/stellar-sdk/xdr";
import {
  instance,
  ownCode,
  pair,
  symbol,
} from "../src/lib/ledger-entry.fixture";
import {
  calling,
  encoded,
  paying,
  type Step,
} from "../src/lib/transaction.fixture";
import {
  accountOf,
  blockLiveHosts,
  contractOf,
  HORIZON_PROVIDERS,
  INDEXER,
  keepInLedger,
  LEDGER_ARCHIVE,
  openArchive,
  sideways,
  wait,
} from "./hermetic";

// what it did first in here is real, and in a ledger of the fixture
const ME = "GB7JKG66CJN3ACX5DX43FOZTTSOI7GZUP547I3BSXIJVUX3NRYUXHE6W";
const TRADES = 12_761_110;
const TRADE =
  "37cab32fa2e7ea9c3e197f468b100b44de1efa4973be567a65d0e429f29a8cfb";
const XRP = "XRP-GA7FCCMTTSUIC37PODEL6EOOSPDRILP6OQI5FWCWDDVDBLJV72W6RINZ";
const [FRIEND, STRANGER] = [accountOf(7), accountOf(8)];
const HISTORY = `/account/${ME}?tab=history`;

const NOW = "2026-12-28T12:00:00Z";
const NEWEST = 66_240_000;
const OLDEST = 60_000_000; // that Horizon still has

/** When a ledger closed, in a world where one does every five seconds. */
const closeOf = (ledger: number) =>
  new Date(Date.parse(NOW) - (NEWEST - ledger) * 5_000)
    .toISOString()
    .replace(".000", "");

/** A payment to FRIEND. Its size tells which one it is, from the newest on. */
interface Payment {
  size: number;
  ledger: number;
  place: number;
  /** how many operations its transaction has */
  steps: number;
  /** what others do with it instead, if all that ME did was to send it */
  forOthers?: Step;
  /** what Horizon tells otherwise about it */
  more?: object;
}

const LONG = 18; // the one that has five operations
const LAST = 22; // that Horizon has

const PAYMENTS = Array.from({ length: 45 }, (_, index): Payment => {
  const size = index + 1;
  const steps = size === LONG ? 5 : 1;
  if (size <= LAST) {
    return { size, steps, ledger: 66_000_000 - size * 100_000, place: 40 };
  }
  // Horizon does not list everything, not even in the ledger where it ends
  return size === LAST + 1
    ? { size, steps, ledger: 66_000_000 - LAST * 100_000, place: 12 }
    : { size, steps, ledger: 83_000_000 - size * 1_000_000, place: 3 };
});

/** The number that Horizon gives the payment, or one of its operations. */
const idOf = ({ ledger, place }: Payment, operation = 0) =>
  String((BigInt(ledger) << 32n) + BigInt((place + 1) * 4096 + operation));

/** The payment the way Horizon lists it among transactions. */
function transactionOf(payment: Payment) {
  const { size, ledger, steps, forOthers } = payment;
  const step = forOthers ?? paying(ME, FRIEND, String(size));
  return {
    hash: size.toString(16).padStart(64, "0"),
    paging_token: idOf(payment),
    successful: true,
    source_account: ME,
    operation_count: steps,
    created_at: closeOf(ledger),
    fee_charged: "100",
    ...encoded(Array(steps).fill(step), { sender: ME }),
  };
}

/** What ME took part in, the last operation first. */
function operationsOf(payment: Payment) {
  const { size, ledger, steps, forOthers, more } = payment;
  const transaction = transactionOf(payment);
  return Array.from({ length: forOthers ? 0 : steps }, (_, index) => ({
    id: idOf(payment, steps - index),
    paging_token: idOf(payment, steps - index),
    transaction_hash: transaction.hash,
    transaction,
    type: "payment",
    source_account: ME,
    from: ME,
    to: FRIEND,
    amount: `${size}.0000000`,
    asset_type: "native",
    created_at: closeOf(ledger),
    ...more,
  }));
}

interface Row {
  ledger: number;
  place: number;
  closed_at: string;
  [fact: string]: unknown;
}

/** The payment the way the index tells it. */
function rowOf({ size, ledger, place, steps }: Payment): Row {
  return {
    ledger,
    place,
    closed_at: closeOf(ledger),
    succeeded: true,
    kind: "payment",
    operations: steps,
    source: ME,
    other: FRIEND,
    sent: { token: "XLM", amount: `${size}0000000` },
  };
}

const FIRST_ROW: Row = {
  ledger: TRADES,
  place: 0,
  closed_at: "2017-08-08T19:30:13Z",
  succeeded: true,
  kind: "offer",
  operations: 1,
  source: ME,
  sent: { token: "XLM", amount: "116843331169" },
  received: { token: XRP, amount: "13549726701" },
};

// ME only signed this one, on Sep 10, 2026, so Horizon does not list it
const SIGNED = 100;
const SIGNED_ROW: Row = {
  ...rowOf({ size: SIGNED, ledger: 64_350_000, place: 7, steps: 1 }),
  source: FRIEND,
  other: STRANGER,
};

// both know the newest ones, and only the index what is older
const ROWS = [
  ...PAYMENTS.slice(14, 16).map(rowOf),
  SIGNED_ROW,
  ...PAYMENTS.slice(16).map(rowOf),
  FIRST_ROW,
];
const OLD_ROWS = ROWS.filter(({ ledger }) => ledger < OLDEST);

const ACCOUNT = {
  id: ME,
  account_id: ME,
  sequence: "47265161609770486",
  subentry_count: 0,
  last_modified_ledger: 65_900_000,
  balances: [{ balance: "100.0000000", asset_type: "native" }],
  signers: [{ key: ME, weight: 1, type: "ed25519_public_key" }],
  thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  flags: {},
  data: {},
};

/** Horizon with these payments, and with every ledger since its oldest. */
function horizonOf(payments: Payment[], isOpen = true) {
  const operations = payments.flatMap(operationsOf);
  const lists: Record<string, Array<{ paging_token: string }>> = {
    transactions: payments.map(transactionOf),
    operations,
    payments: operations,
  };
  return (route: Route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const [, list, id, part] = pathname.split("/");
    const isRising = searchParams.get("order") === "asc";
    const refuse = (status: number) =>
      route.fulfill({ status, json: { status } });
    if (list === "ledgers") {
      const sequence = Number(id ?? (isRising ? OLDEST : NEWEST));
      const ledger = {
        sequence,
        hash: "0d".repeat(32),
        closed_at: closeOf(sequence),
        successful_transaction_count: 50,
        failed_transaction_count: 0,
      };
      return sequence < OLDEST
        ? refuse(410)
        : sequence > NEWEST
          ? refuse(404)
          : route.fulfill({
              json: id ? ledger : { _embedded: { records: [ledger] } },
            });
    }
    if (list !== "accounts" || id !== ME) {
      return refuse(404);
    }
    if (part === undefined) {
      return isOpen ? route.fulfill({ json: ACCOUNT }) : refuse(404);
    }
    const records = lists[part] ?? [];
    if (records.length === 0) {
      return refuse(404);
    }
    const cursor = searchParams.get("cursor");
    const wanted = (isRising ? records.toReversed() : records).filter(
      ({ paging_token: id }) => cursor === null || BigInt(id) < BigInt(cursor),
    );
    const found = wanted.slice(0, Number(searchParams.get("limit")));
    return route.fulfill({
      json: {
        _embedded: {
          records: searchParams.has("join")
            ? found
            : found.map((record) => ({ ...record, transaction: undefined })),
        },
      },
    });
  };
}

async function openHorizon(page: Page, payments: Payment[], isOpen = true) {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, horizonOf(payments, isOpen));
  }
}

/** The index with these rows. Keeps what it was asked, and can be turned off. */
async function openIndex(
  page: Page,
  rows: Row[],
  { leftOut = 0, lastLedger = NEWEST - 1 } = {},
) {
  const index = { asked: [] as string[], isDown: false };
  await page.route(
    `${INDEXER.slice(0, -2)}accounts/${ME}/transactions?*`,
    (route) => {
      const { search, searchParams } = new URL(route.request().url());
      index.asked.push(search);
      if (index.isDown) {
        return route.fulfill({ status: 503, json: { error: "not now" } });
      }
      const limit = Number(searchParams.get("limit"));
      const [ledger, place] = (searchParams.get("before") ?? "Infinity-0")
        .split("-")
        .map(Number);
      const rest = rows.filter(
        (row) =>
          row.closed_at <= (searchParams.get("to") ?? NOW) &&
          (row.ledger < ledger || (row.ledger === ledger && row.place < place)),
      );
      const last = rest[limit - 1];
      return route.fulfill({
        json: {
          transactions: rest.slice(0, limit),
          next: rest.length > limit ? `${last.ledger}-${last.place}` : null,
          left_out: leftOut,
          first_ledger: 2,
          last_ledger: lastLedger,
          last_closed_at: closeOf(lastLedger),
          first: rows.at(-1) ?? null,
        },
      });
    },
  );
  return index;
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await openHorizon(page, PAYMENTS.slice(0, LAST));
});

const title = (page: Page) => page.getByRole("heading", { level: 1 });
// a calendar has some too, but it is no part of the page
const rows = (page: Page) => page.getByRole("main").locator("tbody tr");
const inOrOut = (page: Page, index: number) =>
  rows(page).nth(index).getByRole("cell").nth(2);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

const searchField = (page: Page) =>
  page.getByRole("combobox", { name: "Search" });

/** The way to the page of a transaction, which is how long ago it was. */
const wayOf = (page: Page, index: number) =>
  rows(page).nth(index).getByRole("cell").last().getByRole("link");

const range = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** Waits for rows about these payments, in this order and about no others. */
async function expectPayments(page: Page, sizes: number[]) {
  await expect(rows(page)).toHaveText(
    sizes.map((size) => new RegExp(`\\bsent ${size} XLM\\b`)),
  );
}

const FIRST_PAGE = [...range(1, 16), SIGNED, ...range(17, 19)];
const SECOND_PAGE = range(20, 39);

test("the history joins what both sources have, with each transaction once", async ({
  page,
}) => {
  const { asked } = await openIndex(page, ROWS);
  await page.goto(HISTORY);

  await expectPayments(page, FIRST_PAGE);
  await expect(rows(page).nth(LONG)).toContainText("and 4 more operations");

  await button(page, "Next page").click();
  await expectPayments(page, SECOND_PAGE);

  await button(page, "Next page").click();
  await expect(rows(page)).toHaveCount(7);
  await expect(rows(page).first()).toContainText("sent 40 XLM");
  await expect(rows(page).nth(5)).toContainText("sent 45 XLM");
  await expect(rows(page).last()).toContainText(
    /traded 11,684\.33311 XLM .*for 1,354\.97267 XRP/,
  );
  await expect(button(page, "Next page")).toBeDisabled();

  await button(page, "Previous page").click();
  await expectPayments(page, SECOND_PAGE);
  await button(page, "Previous page").click();
  await expectPayments(page, FIRST_PAGE);
  // one request for each page
  expect(asked).toEqual([
    "?limit=20",
    "?limit=20&before=64100000-40",
    "?limit=20&before=44000000-3",
  ]);
});

test("what an account only sent says what the others did with it", async ({
  page,
}) => {
  const readers: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/assets/listed-")) {
      readers.push(request.url());
    }
  });
  const [first, second, third] = PAYMENTS;
  await openIndex(page, []);
  await openHorizon(page, [first, third]);
  await page.goto(HISTORY);
  await expectPayments(page, [1, 3]);
  // most visitors never need what reads the others
  expect(readers).toEqual([]);

  const sent = { ...second, forOthers: paying(FRIEND, STRANGER, "2") };
  await openHorizon(page, [first, sent, third]);
  await page.reload();
  await expectPayments(page, [1, 2, 3]);
  const row = rows(page).nth(1);
  await expect(row.locator("[data-address]")).toHaveText([/^GADQ/, /^GAEA/]);
  await expect(inOrOut(page, 1)).toHaveText("-");
  await expect(row.getByRole("cell").nth(3)).toHaveText("0.00001 XLM");
  expect(readers).toHaveLength(1);
});

test("a page has 20 transactions, however many operations each has", async ({
  page,
}) => {
  await openIndex(page, []);
  await openHorizon(
    page,
    PAYMENTS.slice(0, LAST).map((payment) => ({ ...payment, steps: 100 })),
  );
  await page.goto(HISTORY);
  await expectPayments(page, range(1, 20));
  await expect(rows(page).first()).toContainText("and 99 more operations");
  await expect(inOrOut(page, 0)).toHaveText("-100 XLM");
  await expect(inOrOut(page, 19)).toHaveText("-2,000 XLM");

  await button(page, "Next page").click();
  await expectPayments(page, [21, LAST]);
  await expect(inOrOut(page, 1)).toHaveText("-2,200 XLM");
});

test("what a call moved for others is seen in its open row", async ({
  page,
}) => {
  const [first, second] = PAYMENTS;
  await openHorizon(page, [
    { ...first, forOthers: calling(FRIEND, contractOf(9), "swap", [ME]) },
    { ...second, forOthers: calling(FRIEND, contractOf(9), "swap", [FRIEND]) },
  ]);
  await openIndex(page, []);
  const moved = { type: "account_credited", amount: "5", asset_type: "native" };
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/effects")
        ? route.fulfill({
            json: { _embedded: { records: [{ ...moved, account: ME }] } },
          })
        : route.fallback(),
    );
  }
  await page.goto(HISTORY);
  await expect(rows(page)).toHaveText([/called.*swap\(\)/, /called.*swap\(\)/]);
  await expect(inOrOut(page, 0)).toHaveText("open to see");
  // it says itself that it cannot change what ME has
  await expect(inOrOut(page, 1)).toHaveText("-");

  await button(page, "open to see what moved on Dec 8, 2026, 19:46").click();
  await expect(inOrOut(page, 0)).toHaveText("+5 XLM");
  await expect(rows(page).first().locator("summary")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows(page).first()).not.toContainText("Open transaction");
  await expect(inOrOut(page, 0)).toHaveText("+5 XLM");
});

test("a page above the end of the index costs no request of its own", async ({
  page,
}) => {
  const rowsBelow = PAYMENTS.slice(LAST).map(rowOf);
  const { asked } = await openIndex(page, rowsBelow, {
    lastLedger: 63_900_000,
  });
  await page.goto(HISTORY);
  await expectPayments(page, range(1, 20));
  await button(page, "Next page").click();
  // that one begins above it too, and is filled up from the same answer
  await expectPayments(page, range(21, 40));
  expect(asked).toEqual(["?limit=20", "?limit=20&before=43000000-3"]);
});

test("a page waits for Horizon, and shows what it has before the index answers", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  const [horizonAnswers, letHorizon] = wait();
  const [indexAnswers, letIndex] = wait();
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, async (route) => {
      if (/\/(transactions|operations)\?/.test(route.request().url())) {
        await horizonAnswers;
      }
      return route.fallback();
    });
  }
  await page.goto(HISTORY);
  await expect(page.getByText("Back to its first transaction")).toBeVisible();
  await expect(rows(page).getByRole("link")).toHaveCount(0);

  await page.route(`${INDEXER.slice(0, -2)}accounts/**`, async (route) => {
    await indexAnswers;
    return route.fallback();
  });
  letHorizon();
  await expectPayments(page, FIRST_PAGE);
  await button(page, "Next page").click();
  await expect(rows(page).first()).toContainText("sent 20 XLM");
  await expect(rows(page).nth(2)).toContainText("sent 22 XLM");
  await expect(rows(page)).toHaveCount(3 + 6); // of which the last are empty
  await expect(button(page, "Next page")).toBeDisabled();

  letIndex();
  await expectPayments(page, SECOND_PAGE);
  await expect(button(page, "Next page")).toBeEnabled();
});

test("a row reads the same whoever tells about it", async ({ page }) => {
  await openIndex(page, ROWS);
  await page.goto(HISTORY);
  await button(page, "Next page").click();

  const cells = async (index: number) =>
    (await rows(page).nth(index).getByRole("cell").allTextContents()).map(
      (text) => text.replace(/\d+/g, "N"),
    );
  await expectPayments(page, SECOND_PAGE);
  const [type, sentence, inOrOut, fee, age] = await cells(2);
  expect(type).toBe("Payment");
  expect(sentence).toMatch(/^GBN.*sent N XLM.*to GAD.*$/);
  expect(inOrOut).toMatch(/N XLM$/);
  expect(await cells(3)).toEqual([type, sentence, inOrOut, "-", age]);
  expect(fee).toBe("N.N XLM");
});

test("an account that was quiet for years shows what it did before", async ({
  page,
}) => {
  await openHorizon(page, []);
  await openIndex(page, OLD_ROWS, { leftOut: 2_279 });
  await page.goto(HISTORY);

  await expectPayments(page, range(24, 43));
  // none of these rows knows what it cost
  await expect(page.getByRole("columnheader")).toHaveText([
    "Type",
    "Transaction",
    "In or out",
    "Age",
  ]);

  const reach = page.getByText("Back to its first transaction on");
  await expect(reach).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Aug 8, 2017", exact: true }),
  ).toHaveAttribute("href", `/tx/${TRADES}-0`);
  await page.getByRole("tabpanel").getByLabel("What is this?").hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Everything this account took part in, sent, paid for or signed. Some can be missing: from before Jan 1, 2026, transactions that failed or only placed an offer (up to 2,279 of its own); since Dec 28, 2026, calls that it only signed and somebody else sent. Trades with an offer it had left open are not listed.",
  );
});

test("an account that is new to the index has all of its history", async ({
  page,
}) => {
  await openHorizon(page, PAYMENTS.slice(0, 3));
  await openIndex(page, []);
  await page.goto(HISTORY);

  await expectPayments(page, [1, 2, 3]);
  await expect(button(page, "Next page")).toBeDisabled();
  const first = page.getByRole("link", { name: "Nov 27, 2026", exact: true });
  await expect(first).toHaveAttribute("href", `/tx/${"3".padStart(64, "0")}`);
  await first.hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Nov 27, 2026, 06:00:00 UTC",
  );
});

test("a server that keeps less than another one ends its list earlier", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  const [first, second] = HORIZON_PROVIDERS;
  await page.route(first, (route) => route.abort());
  await page.route(second, (route) =>
    new URL(route.request().url()).searchParams.has("cursor")
      ? route.fulfill({ status: 410, json: { status: 410 } })
      : route.fallback(),
  );
  await page.goto(HISTORY);
  await expectPayments(page, FIRST_PAGE);
  await button(page, "Next page").click();
  await expectPayments(page, SECOND_PAGE);
});

test("days that nobody can show are named", async ({ page }) => {
  await openIndex(page, OLD_ROWS, { lastLedger: 59_500_000 });
  await page.goto(HISTORY);
  await expect(
    page.getByText(
      "What happened between Dec 3, 2025 and Jan 1, 2026 is missing here for now.",
    ),
  ).toBeVisible();
});

test("when the index is out of reach the rest works, and it can be asked again", async ({
  page,
}) => {
  const index = await openIndex(page, ROWS);
  index.isDown = true;
  await page.goto(HISTORY);
  await expectPayments(page, range(1, 20));
  await expect(page.getByText("Back to Jan 1, 2026")).toBeVisible();
  await expect(
    page.getByText(
      "Could not load the transactions that this account only signed.",
    ),
  ).toBeVisible();
  await page.getByRole("tabpanel").getByLabel("What is this?").hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "What is older, and what this account only signed, could not be loaded just now.",
  );

  await button(page, "Next page").click();
  await expectPayments(page, [21, LAST]);
  await expect(
    page.getByText(
      "Could not load older transactions, and those that this account only signed.",
    ),
  ).toBeVisible();

  index.isDown = false;
  await button(page, "Try again now").click();
  await expectPayments(page, range(21, 40));
  await expect(page.getByText("Could not load")).toBeHidden();
});

test("nothing in the last year is not said to be nothing at all", async ({
  page,
}) => {
  await openHorizon(page, []);
  const index = await openIndex(page, OLD_ROWS);
  index.isDown = true;
  await page.goto(HISTORY);
  await expect(
    page.getByText("Could not load the history of this account."),
  ).toBeVisible();
  await expect(page.getByText("No transactions")).toBeHidden();

  index.isDown = false;
  await button(page, "Try again now").click();
  await expectPayments(page, range(24, 43));
});

/** Horizon without these lists of any account, until it is let. */
async function hideLists(page: Page, ...lists: string[]) {
  const horizon = { isDown: true };
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname } = new URL(route.request().url());
      return horizon.isDown && lists.some((list) => pathname.endsWith(list))
        ? route.fulfill({ status: 503, json: {} })
        : route.fallback();
    });
  }
  return horizon;
}

test("a list of operations that fails takes no row and no amount away", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  await hideLists(page, "/operations");
  await page.goto(HISTORY);
  await expectPayments(page, FIRST_PAGE);
  await expect(inOrOut(page, 0)).toHaveText("-1 XLM");
  await expect(rows(page).nth(LONG)).toContainText("and 4 more operations");
  await expect(inOrOut(page, LONG)).toHaveText("-90 XLM");
  await expect(page.getByText("Could not load")).toBeHidden();
});

test("when only Horizon is out of reach the index shows what it has", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  const horizon = await hideLists(page, "/transactions", "/operations");
  await page.goto(HISTORY);
  await expectPayments(page, [15, 16, SIGNED, ...range(17, 33)]);
  const above = page.getByText(
    "Could not load the newest transactions, since Dec 28, 2026, and some older ones.",
  );
  await expect(above).toBeVisible();
  await button(page, "Next page").click();
  await expect(rows(page).first()).toContainText("sent 34 XLM");
  await expect(
    page.getByText("Could not load some of the transactions."),
  ).toBeVisible();
  await button(page, "Previous page").click();
  await expect(above).toBeVisible();

  horizon.isDown = false;
  await button(page, "Try again now").click();
  await expectPayments(page, FIRST_PAGE);
  await expect(page.getByText("Could not load")).toBeHidden();
});

test("nothing is said about days that only one of the two could look up", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  const horizon = await hideLists(page, "/transactions", "/operations");
  // Horizon has some in October, and the index none
  await page.goto(`${HISTORY}&from=2026-10-01&to=2026-10-31`);
  await expect(
    page.getByText(
      "Could not load the transactions from Oct 1 to Oct 31, 2026.",
    ),
  ).toBeVisible();
  await expect(page.getByText("No transactions")).toBeHidden();

  horizon.isDown = false;
  await button(page, "Try again now").click();
  await expectPayments(page, range(8, 12));
});

test("without the search for some days the index still shows its own", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  const [isKnown, tell] = wait();
  let isDown = true;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, async (route) => {
      if (isDown && route.request().url().includes("/ledgers")) {
        await isKnown;
        return route.fulfill({ status: 503, json: {} });
      }
      return route.fallback();
    });
  }
  await page.goto(`${HISTORY}&from=2025-07-01&to=2026-09-30`);
  await expect(page.getByText("From Jul 1, 2025")).toBeVisible();
  tell();
  await expectPayments(page, [15, 16, SIGNED, ...range(17, 26)]);
  await expect(
    page.getByText("Could not load some of the transactions."),
  ).toBeVisible();
  isDown = false;
  await button(page, "Try again now").click();
  await expectPayments(page, [...range(13, 16), SIGNED, ...range(17, 26)]);
});

test("a row without a hash leads to its transaction, and back", async ({
  page,
}) => {
  const read = await openArchive(page);
  await openHorizon(page, []);
  await openIndex(page, [FIRST_ROW]);
  await page.goto(HISTORY);

  await expect(wayOf(page, 0)).toHaveAttribute("href", `/tx/${TRADES}-0`);
  await wayOf(page, 0).click();
  await expect(page).toHaveURL(`/tx/${TRADE}?ledger=${TRADES}`);
  await expect(title(page)).toHaveText("Transaction succeeded");
  expect(read).toEqual([TRADES]);

  await page.goBack();
  await expect(page).toHaveURL(HISTORY);
  await expect(rows(page)).toHaveCount(1);
});

test("a row without a hash opens into the same details", async ({ page }) => {
  await openHorizon(page, []);
  // one more operation can have moved more than the row tells
  await openIndex(page, [{ ...FIRST_ROW, operations: 2 }]);
  await page.goto(HISTORY);
  const row = rows(page).first();
  await expect(row).toContainText("and 1 more operation");
  const opens = button(page, "open to see what moved on Aug 8, 2017, 19:30");
  await expect(opens).toHaveText("open to see");
  await opens.focus();
  await page.keyboard.press("Enter");
  await expect(row).toContainText("Could not load this transaction.");
  await expect(row).toContainText("not known");
  // the button is gone, and the same key closes the row again
  await expect(row.locator("summary")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row).not.toContainText("Could not load");
  await page.keyboard.press("Enter");
  await expect(row).toContainText("Could not load this transaction.");

  await openArchive(page);
  await button(page, "Try again now").click();
  await expect(
    row.getByRole("link", { name: "Open transaction 37cab32f...f29a8cfb" }),
  ).toHaveAttribute("href", `/tx/${TRADE}?ledger=${TRADES}`);
  await expect(row).toContainText("Net change");
  await expect(row.getByRole("cell").nth(2)).toHaveText(
    /^\+1,354 XRP .*-11,684 XLM$/,
  );
  // which no column of this table has
  await expect(row).toContainText("Fee 0.00001 XLM");
});

test("an open row says its fee once, where there is a column for it", async ({
  page,
}) => {
  await openArchive(page);
  await openHorizon(page, PAYMENTS.slice(0, 2));
  await openIndex(page, [FIRST_ROW]);
  await page.goto(HISTORY);
  await expect(rows(page)).toHaveCount(3);
  const row = rows(page).last();
  await expect(row.getByRole("cell").nth(3)).toHaveText("-");
  await row.locator("summary").click({ position: { x: 6, y: 10 } });
  await expect(row.getByRole("cell").nth(3)).toHaveText("0.00001 XLM");
  await expect(row).not.toContainText("Fee");
});

test("places where there is no transaction say why", async ({ page }) => {
  await openArchive(page);
  const heading = page.getByRole("heading", {
    name: "There is no transaction at this place",
  });

  await page.goto(`/tx/${TRADES}-4`);
  await expect(heading).toBeVisible();
  await expect(page.getByRole("main")).toContainText(
    "This link asks for transaction 5 of ledger 12,761,110. That ledger has only 4 transactions.",
  );

  await page.goto(`/tx/${NEWEST + 1}-0`);
  await expect(heading).toBeVisible();
  await expect(page.getByRole("main")).toContainText(
    "That ledger is not in the records.",
  );

  // every ledger is there a little later than in Horizon
  await page.goto(`/tx/${NEWEST}-0`);
  await expect(
    page.getByRole("heading", {
      name: "This transaction is not in the archive yet",
    }),
  ).toBeVisible();

  // more than there can be in one ledger
  await page.goto(`/tx/${TRADES}-1048576`);
  await expect(
    page.getByRole("heading", { name: "Not a valid transaction hash" }),
  ).toBeVisible();
});

test("a place that cannot be looked up now can be tried again", async ({
  page,
}) => {
  await page.goto(`/tx/${TRADES}-0`);
  await expect(
    page.getByRole("heading", { name: "Could not load this transaction" }),
  ).toBeVisible();
  await openArchive(page);
  await button(page, "Try again now").click();
  await expect(page).toHaveURL(`/tx/${TRADE}?ledger=${TRADES}`);
});

test("picking days leads to them, however far back", async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  const { asked } = await openIndex(page, ROWS);
  await page.goto(HISTORY);
  await expectPayments(page, FIRST_PAGE);

  await button(page, "Pick days").click();
  await expect(page.getByRole("dialog", { name: "Pick days" })).toBeVisible();
  await page.getByLabel("Choose the Year").selectOption("2025");
  await page.getByLabel("Choose the Month").selectOption("Jul");
  await page.getByRole("button", { name: /July 1st, 2025/ }).click();
  await expect(page.getByText("No transactions on Jul 1, 2025.")).toBeVisible();
  await page.getByRole("button", { name: /July 31st, 2025/ }).click();
  await expectPayments(page, [26]);
  await expect(page).toHaveURL(`${HISTORY}&from=2025-07-01&to=2025-07-31`);
  expect(asked).toContain("?limit=20&to=2025-07-31T23%3A59%3A59Z");

  // no day can be picked from before its first transaction
  await expect(
    page.getByLabel("Choose the Year").locator("option").first(),
  ).toHaveText("2017");
  await page.getByLabel("Choose the Year").selectOption("2017");
  const day = (name: string) => page.getByRole("button", { name });
  await expect(day("August 7th, 2017")).toBeDisabled();
  await expect(day("August 8th, 2017")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Jul 1 to Jul 31, 2025")).toBeVisible();
  await button(page, "Show all").click();
  await expect(page).toHaveURL(HISTORY);
  await expectPayments(page, FIRST_PAGE);
});

/** What has the focus, which falls to the page when a button is gone. */
const focused = (page: Page) => page.locator(":focus");

test("the keyboard does not lose its place when the days change", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  await page.goto(`${HISTORY}&from=2017-08-10&to=2017-08-12`);
  await button(page, "Aug 8, 2017").focus();
  await page.keyboard.press("Enter");
  await expect(focused(page)).toContainText("On Aug 8, 2017");

  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(focused(page)).toHaveText("Show all");
  await page.keyboard.press("Enter");
  await expect(focused(page)).toContainText("Back to its first transaction");
});

test("clearing the days keeps the calendar open and leads back to its button", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  await page.goto(`${HISTORY}&from=2017-08-08&to=2017-08-08`);
  await expect(rows(page)).toHaveCount(1);
  await button(page, "Pick days").click();
  await button(page, "Clear").focus();
  await page.keyboard.press("Enter");
  await expectPayments(page, FIRST_PAGE);
  await expect(button(page, "Clear")).toBeDisabled();
  await expect(focused(page)).toHaveText("Clear");
  await page.keyboard.press("Escape");
  await expect(button(page, "Pick days")).toBeFocused();
});

test("the calendar keeps its place while the list below it changes", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(NOW));
  await openIndex(page, ROWS);
  const [isKnown, tell] = wait();
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, async (route) => {
      if (route.request().url().includes("/ledgers?order=desc")) {
        await isKnown;
      }
      return route.fallback();
    });
  }
  await page.goto(HISTORY);
  await expectPayments(page, FIRST_PAGE);
  await rows(page).last().scrollIntoViewIfNeeded();
  await button(page, "Pick days").click();
  const calendar = page.getByRole("grid");
  await expect(calendar).toBeInViewport({ ratio: 1 });
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map(({ finished }) => finished)),
  );
  const place = await calendar.boundingBox();

  await page.getByRole("button", { name: /December 8th, 2026/ }).click();
  await expect(page.getByText("On Dec 8, 2026")).toBeAttached();
  // where these days begin is not known yet, and no other row stands for them
  await expect(rows(page).getByRole("link")).toHaveCount(0);
  expect(await calendar.boundingBox()).toEqual(place);
  const year = page.getByRole("combobox", { name: "Choose the Year" });
  await year.focus();

  tell();
  await expectPayments(page, [1]);
  await expect(rows(page).first()).toBeInViewport();
  expect(await calendar.boundingBox()).toEqual(place);
  await expect(year).toBeFocused(); // or an open menu would have closed
});

test("days are looked up in both sources, whichever way round they stand", async ({
  page,
}) => {
  const { asked } = await openIndex(page, ROWS);
  await page.goto(`${HISTORY}&from=2026-10-31&to=2026-10-01`);
  await expectPayments(page, range(8, 12));
  await expect(page.getByText("From Oct 1 to Oct 31, 2026")).toBeVisible();
  expect(asked.toSorted()).toEqual([
    "?limit=20",
    "?limit=20&to=2026-10-31T23%3A59%3A59Z",
  ]);
});

test("what an account only signed is on its day, and is the last one before others", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  await page.goto(`${HISTORY}&from=2026-09-11&to=2026-09-12`);
  await expect(
    page.getByText("No transactions from Sep 11 to Sep 12, 2026."),
  ).toBeVisible();
  await button(page, "Sep 10, 2026").click();
  await expectPayments(page, [SIGNED]);
  await expect(rows(page).first().getByRole("cell").nth(2)).toHaveText("-");
});

test("days on both sides of the end of Horizon are all there", async ({
  page,
}) => {
  await openIndex(page, ROWS);
  await page.goto(`${HISTORY}&from=2025-07-01&to=2026-08-31`);
  // the newest of them is from the 27th, the oldest from the 12th of July
  await expectPayments(page, [19, 20, 21, 22, 23, 24, 25, 26]);
  await expect(button(page, "Next page")).toBeDisabled();
});

test("days without a transaction lead to the last one before", async ({
  page,
}) => {
  await openArchive(page);
  await openIndex(page, ROWS);
  await page.goto(`${HISTORY}&from=2017-08-10&to=2017-08-12`);
  await expect(
    page.getByText("No transactions from Aug 10 to Aug 12, 2017."),
  ).toBeVisible();
  await button(page, "Aug 8, 2017").click();
  await expect(page).toHaveURL(`${HISTORY}&from=2017-08-08&to=2017-08-08`);
  await expect(rows(page)).toHaveCount(1);

  // the days are still picked for whoever comes back from there
  await wayOf(page, 0).click();
  await expect(title(page)).toHaveText("Transaction succeeded");
  await page.goBack();
  await expect(page.getByText("On Aug 8, 2017")).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
});

test("a server that passes over the end of the days is not believed", async ({
  page,
}) => {
  await page.route(`${INDEXER.slice(0, -2)}accounts/**`, (route) =>
    route.fulfill({
      json: {
        transactions: [rowOf(PAYMENTS[14])],
        left_out: 0,
        first_ledger: 2,
        last_ledger: NEWEST,
      },
    }),
  );
  await page.goto(`${HISTORY}&from=2017-06-01&to=2017-06-30`);
  await expect(
    page.getByText("Could not load the transactions from Jun 1 to Jun 30"),
  ).toBeVisible();
});

const CLOSING: Row = {
  ...rowOf(PAYMENTS[23]),
  kind: "account_merge",
};

test("a token that comes back to its issuer did not close it", async ({
  page,
}) => {
  const back: Payment = {
    ...PAYMENTS[1],
    more: {
      source_account: FRIEND,
      from: FRIEND,
      to: ME,
      asset_type: "credit_alphanum4",
      asset_code: "USD",
      asset_issuer: ME,
    },
  };
  await openHorizon(page, [back], false);
  await openIndex(page, [
    {
      ...rowOf(back),
      source: FRIEND,
      other: ME,
      sent: { token: `USD-${ME}`, amount: "20000000" },
    },
    CLOSING,
  ]);
  await page.goto(`/account/${ME}`);
  await expect(
    page.getByText("This account was closed on Nov 4, 2025, 12:26."),
  ).toBeVisible();

  // the merge can also be one that Horizon still has
  const merge = { type: "account_merge", account: ME, into: FRIEND };
  await openHorizon(page, [back, { ...PAYMENTS[2], more: merge }], false);
  await page.reload();
  await expect(
    page.getByText("This account was closed on Nov 27, 2026, 06:00."),
  ).toBeVisible();

  // and without any nobody can say that it was closed then
  await openHorizon(page, [back], false);
  await openIndex(page, OLD_ROWS);
  await page.reload();
  await expect(
    page.getByText(
      "There is no account at this address now. Its last known transaction was on Dec 3, 2026, 00:53.",
    ),
  ).toBeVisible();
});

test("an account that was closed years ago shows its history", async ({
  page,
}) => {
  await openHorizon(page, [], false);
  await openIndex(page, [CLOSING, ...OLD_ROWS.slice(1)]);
  await page.goto(`/account/${ME}`);
  await expect(
    page.getByText("This account was closed on Nov 4, 2025, 12:26."),
  ).toBeVisible();
  // its payments are nowhere any more, so no money can be followed
  await expect(page.getByRole("tab")).toHaveText(["History"]);
  await expect(rows(page).first()).toContainText(
    "closed its account and gave all its XLM",
  );
  await expect(rows(page)).toHaveCount(20);
});

test("a last transaction that closed nothing is not called the end", async ({
  page,
}) => {
  await openHorizon(page, [], false);
  await openIndex(page, OLD_ROWS);
  await page.goto(`/account/${ME}`);
  await expect(
    page.getByText(
      "There is no account at this address now. Its last known transaction was on Nov 4, 2025, 12:26.",
    ),
  ).toBeVisible();
  await expectPayments(page, range(24, 43));
});

test("an address that nobody ever used is told from one that was closed", async ({
  page,
}) => {
  await openHorizon(page, [], false);
  const index = await openIndex(page, []);
  index.isDown = true;
  await page.goto(`/account/${ME}`);
  await expect(
    page.getByRole("heading", { name: "There is no account at this address" }),
  ).toBeVisible();
  const reason = page.getByText("Nobody has done that yet");
  await expect(reason).toContainText(
    "yet, or the account was closed before Jan 1, 2026.",
  );
  await expect(page.getByText("Could not load older records.")).toBeVisible();

  index.isDown = false;
  await button(page, "Try again now").click();
  await expect(reason).not.toContainText("closed");
  await expect(page.getByText("Could not load")).toBeHidden();
  await expect(page.getByRole("tab")).toHaveCount(0);
});

test("a token of a contract is counted in its own decimals", async ({
  page,
}) => {
  const [POOL, SHARE, UNKNOWN] = [21, 22, 23].map(contractOf);
  await keepInLedger(page, [
    instance(SHARE, ownCode(), [
      pair(
        symbol("METADATA"),
        xdr.ScVal.scvMap([pair(symbol("decimal"), xdr.ScVal.scvU32(3))]),
      ),
    ]),
  ]);
  await openHorizon(page, []);
  const deposit = {
    ...OLD_ROWS[0],
    kind: "contract_call",
    function: "deposit",
    other: POOL,
    sent: { token: "XLM", amount: "50000000" },
  };
  await openIndex(page, [
    { ...deposit, received: { token: SHARE, amount: "1234567" } },
    { ...deposit, place: 2, received: { token: UNKNOWN, amount: "1234567" } },
  ]);
  await page.goto(HISTORY);

  const short = (address: string) =>
    `${address.slice(0, 4)}...${address.slice(-4)}`;
  await expect(rows(page).first()).toContainText(
    `called ${short(POOL)} deposit with 5 XLM`,
  );
  await expect(rows(page).first()).toContainText(
    `for 1,234.567 ${short(SHARE)}`,
  );
  // without its decimals nobody can say how many of it there are
  await expect(rows(page).nth(1)).toContainText(`for ${short(UNKNOWN)}`);
});

test("the other networks have no more than Horizon", async ({ page }) => {
  const sent = { ...PAYMENTS[4], forOthers: paying(FRIEND, STRANGER, "5") };
  await page.route(
    "https://horizon-testnet.stellar.org/**",
    horizonOf(PAYMENTS.slice(0, LAST).with(4, sent)),
  );
  const { asked } = await openIndex(page, ROWS);
  await page.goto(`${HISTORY}&network=testnet&from=2025-07-01`);
  await expectPayments(page, range(1, 20));
  await expect(inOrOut(page, 3)).toHaveText("-4 XLM");
  await expect(inOrOut(page, 4)).toHaveText("-");
  await expect(button(page, "Pick days")).toHaveCount(0);
  await expect(page.getByText("Back to")).toHaveCount(0);
  await button(page, "Next page").click();
  await expectPayments(page, [21, LAST]);
  await expect(button(page, "Next page")).toBeDisabled();
  expect(asked).toEqual([]);

  await page.goto(`/tx/${TRADES}-0?network=testnet`);
  await expect(
    page.getByRole("heading", { name: "Not a valid transaction hash" }),
  ).toBeVisible();
  await page.goto("/?network=testnet");
  await searchField(page).fill(`${TRADES}-0`);
  await expect(page.getByRole("option")).toHaveCount(0);
});

test("a transaction is found by its place in a ledger, and stays among the last ones", async ({
  page,
}) => {
  await openArchive(page);
  await page.goto("/");
  await searchField(page).fill(` ${TRADES}-0`);
  const option = page.getByRole("option", { name: `${TRADES}-0 Transaction` });
  await expect(option).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/tx/${TRADE}?ledger=${TRADES}`);

  await page.goto("/");
  await searchField(page).focus();
  await expect(option).toBeVisible();
});

test("on the other networks nothing leads to a longer history", async ({
  page,
}) => {
  await page.route("https://horizon-testnet.stellar.org/**", horizonOf([]));
  for (const [tab, says] of [
    ["", "No activity in the public history."],
    ["&tab=flow", "this account has no payments in the public history."],
  ]) {
    await page.goto(`/account/${ME}?network=testnet${tab}`);
    await expect(page.getByText(says)).toBeVisible();
    await expect(page.getByRole("link", { name: "Full history" })).toHaveCount(
      0,
    );
  }
});

for (const width of [320, 390, 768]) {
  test(`nothing of an old history hides at the side at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openArchive(page);
    await openHorizon(page, []);
    await openIndex(page, [
      ...OLD_ROWS.slice(0, 5),
      { ...FIRST_ROW, place: 2, succeeded: false },
      { ...FIRST_ROW, operations: 2 },
    ]);
    await page.goto(HISTORY);
    await rows(page)
      .last()
      .locator("summary")
      .click({ position: { x: 6, y: 10 } });
    await expect(rows(page).last()).toContainText("Net change");
    expect(await sideways(page), "the list").toEqual([]);

    await button(page, "Pick days").click();
    await expect(page.getByLabel("Choose the Year")).toBeInViewport({
      ratio: 1,
    });
    await expect(button(page, "Clear")).toBeInViewport({ ratio: 1 });
    expect(await sideways(page), "the calendar").toEqual([]);

    await page.goto(`${HISTORY}&from=2018-12-30&to=2019-01-02`);
    await expect(page.getByText("No transactions")).toBeVisible();
    expect(await sideways(page), "some days").toEqual([]);
  });
}

test("an archive that fails leaves the list as it is", async ({ page }) => {
  await page.route(LEDGER_ARCHIVE, (route) => route.fulfill({ status: 503 }));
  await openHorizon(page, []);
  await openIndex(page, OLD_ROWS);
  await page.goto(HISTORY);
  await expectPayments(page, range(24, 43));
  await rows(page)
    .nth(2)
    .locator("summary")
    .click({ position: { x: 6, y: 10 } });
  await expect(rows(page).nth(2)).toContainText(
    "Could not load this transaction.",
  );
  await expectPayments(page, range(24, 43));
});
