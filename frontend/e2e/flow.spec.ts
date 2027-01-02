import { expect, test, type Page, type Route } from "@playwright/test";
import {
  blockLiveHosts,
  HORIZON_PROVIDERS,
  LABELS,
  labelWith,
  sideways,
} from "./hermetic";

const ME = "GAFQWCYLBMFQWCYLBMFQWCYLBMFQWCYLBMFQWCYLBMFQWCYLBMFQWYPX";
const BOSS = "GAGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYXH2";
const FRIEND = "GAGQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ3Y7Y";
const BROKER = "GAHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4IX7";
const TRADER = "GAHQ6DYPB4HQ6DYPB4HQ6DYPB4HQ6DYPB4HQ6DYPB4HQ6DYPB4HQ7HP5";
const EXCHANGE = "GAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBBKGO";
const LANDLORD = "GAIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCF6M";
// the same first and last four letters as FRIEND, and closed at the end
const COPY = "GAGQ253XO53XO53XO53XO53XO53XO53XO4AAB3JYO53XO53XO53Q3Y7Y";

const USDC = {
  asset_type: "credit_alphanum4",
  asset_code: "USDC",
  asset_issuer: "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S",
};
const XLM = { asset_type: "native" };

const pay = (
  from: string,
  to: string,
  amount: string,
  asset: object = XLM,
) => ({
  type: "payment",
  from,
  to,
  amount,
  ...asset,
});

const CLOSED_WITH_1_49998_XLM =
  "AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAAIAAAAAAAAAAAA5LnoAAAAAA==";

const PAYMENTS = [
  // before any of the money below got there
  pay(FRIEND, BROKER, "9999.0000000"),
  pay(BOSS, ME, "5000.0000000"),
  pay(ME, FRIEND, "3000.0000000"),
  pay(ME, TRADER, "1000.0000000"),
  pay(COPY, ME, "0.0001000"),
  pay(ME, TRADER, "500.0000000"),
  pay(FRIEND, BROKER, "2500.0000000"),
  {
    type: "path_payment_strict_send",
    from: TRADER,
    to: TRADER,
    source_asset_type: "native",
    source_amount: "1500.0000000",
    amount: "300.0000000",
    ...USDC,
  },
  pay(TRADER, LANDLORD, "280.0000000", USDC),
  pay(BROKER, EXCHANGE, "2400.0000000"),
  pay(EXCHANGE, BOSS, "77.0000000"),
  {
    type: "account_merge",
    account: COPY,
    from: COPY,
    into: LANDLORD,
    to: LANDLORD,
    transaction: { result_xdr: CLOSED_WITH_1_49998_XLM },
  },
].map((payment, index) => ({
  ...payment,
  id: String(284300000000000001n + BigInt(index) * 4096n),
  transaction_hash: index.toString(16).padStart(64, "a"),
  created_at: `2026-08-24T10:${String(index).padStart(2, "0")}:00Z`,
}));

/** Answers from PAYMENTS the way Horizon does: by account, order and cursor. */
function paymentsOf(url: URL) {
  const address = url.pathname.split("/")[2];
  const isNewestFirst = url.searchParams.get("order") === "desc";
  const cursor = url.searchParams.get("cursor");
  const records = PAYMENTS.filter(
    ({ id, from, to }) =>
      (from === address || to === address) &&
      (cursor === null ||
        (isNewestFirst
          ? BigInt(id) < BigInt(cursor)
          : BigInt(id) > BigInt(cursor))),
  );
  return isNewestFirst ? records.reverse() : records;
}

function horizonHandler(route: Route) {
  const url = new URL(route.request().url());
  if (/^\/accounts\/.*\/(payments|operations)$/.test(url.pathname)) {
    return route.fulfill({ json: { _embedded: { records: paymentsOf(url) } } });
  }
  if (url.pathname.endsWith("/effects")) {
    return route.fulfill({ json: { _embedded: { records: [] } } });
  }
  if (url.pathname.startsWith("/transactions/")) {
    const [, , hash, list] = url.pathname.split("/");
    const payment = PAYMENTS.find(
      ({ transaction_hash }) => transaction_hash === hash,
    )!;
    return route.fulfill({
      json:
        list === "operations"
          ? {
              _embedded: {
                records: [{ ...payment, source_account: payment.from }],
              },
            }
          : {
              hash,
              successful: true,
              ledger: 66194101,
              created_at: payment.created_at,
              source_account: payment.from,
              source_account_sequence: "1",
              operation_count: 1,
              fee_charged: "100",
              max_fee: "100",
              memo_type: "none",
            },
    });
  }
  if (url.pathname.startsWith("/accounts/")) {
    const id = url.pathname.split("/")[2];
    if (id === COPY) {
      return route.fulfill({ status: 404, json: { status: 404 } });
    }
    return route.fulfill({
      json: {
        id,
        account_id: id,
        sequence: "1",
        subentry_count: 0,
        balances: [{ balance: "10.0000000", asset_type: "native" }],
        signers: [{ key: id, weight: 1, type: "ed25519_public_key" }],
        thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
        flags: {},
        data: {},
      },
    });
  }
  return route.abort();
}

const TRAILS = "https://trails.example/**";

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  // none of these payments is in the table of transfers
  await page.route(TRAILS, (route) =>
    route.fulfill({ status: 404, json: { error: "no such transfer" } }),
  );
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, horizonHandler);
  }
  await labelWith(page, {
    names: [
      {
        address: EXCHANGE,
        name: "Big Exchange",
        kind: "exchange",
        source: "https://exchange.example/deposits",
      },
    ],
    reports: [
      {
        address: LANDLORD,
        note: "Took rent for a room that does not exist.",
        source: "https://github.com/soroscan-io/directory/issues/7",
      },
    ],
  });
});

const short = (address: string) =>
  `${address.slice(0, 4)}...${address.slice(-4)}`;

/** The card of an account the money went to, or came from. */
const card = (page: Page, who: string) =>
  page.getByRole("button", { name: `Follow the money to ${who}` });

const THE_END = "Money of many customers is kept together here";

test("money can be followed from account to account, up to an exchange", async ({
  page,
}) => {
  await page.goto(`/account/${ME}`);
  await page.getByRole("tab", { name: "Money flow" }).click();

  await expect(
    page.getByText("Based on 5 payments in the last year or so, back to Aug"),
  ).toBeVisible();
  await expect(page.getByText("Received5,000 XLM")).toBeVisible();
  await expect(page.getByText("Sent4,500 XLM")).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: `Follow the money back to ${short(BOSS)}`,
    }),
  ).toBeVisible();

  await card(page, short(FRIEND)).click();
  await expect(
    page.getByRole("heading", { name: "Then went to" }),
  ).toBeVisible();
  await expect(page.getByText("2,500 XLM")).toBeVisible();
  // what the friend paid before the money arrived is not part of the trail
  await expect(page.getByText("9,999 XLM")).toBeHidden();

  await card(page, short(BROKER)).click();
  await card(page, "Big Exchange").click();
  await expect(page.getByText(THE_END)).toBeVisible();
  await page.getByRole("button", { name: "Follow anyway" }).click();
  await expect(page.getByText("77 XLM")).toBeVisible();

  // closing an account closes everything that was reached through it
  await card(page, short(FRIEND)).click();
  await expect(card(page, short(BROKER))).toBeHidden();
  await expect(card(page, "Big Exchange")).toBeHidden();
});

test("one press follows the largest amounts, and its link shows the same trail", async ({
  page,
}) => {
  await page.goto(`/account/${ME}?tab=flow`);
  await page.getByRole("button", { name: "Follow the largest" }).click();
  await expect(page.getByText(THE_END)).toBeVisible();
  const trail = page.getByRole("button", {
    name: "Follow the money",
    expanded: true,
  });
  await expect(trail).toHaveCount(3);

  await page.reload();
  await expect(page.getByText(THE_END)).toBeVisible();
  await expect(trail).toHaveCount(3);

  await page.getByRole("button", { name: "Start over" }).click();
  await expect(trail).toHaveCount(0);
  await expect(page).toHaveURL(/tab=flow&asset=XLM$/);
});

test("an account closed with nothing on it left no money to follow", async ({
  page,
}) => {
  const merge = {
    ...PAYMENTS.at(-1),
    transaction: {
      result_xdr: "AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAA==",
    },
  };
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes(`/accounts/${COPY}/payments`)
        ? route.fulfill({ json: { _embedded: { records: [merge] } } })
        : route.fallback(),
    );
  }
  await page.goto(`/account/${COPY}?tab=flow`);
  await expect(page.getByText("There is no money to follow")).toBeVisible();
});

test("money that was traded is followed as what it became", async ({
  page,
}) => {
  await page.goto(`/account/${ME}?tab=flow`);
  await card(page, short(TRADER)).click();
  await expect(page.getByText("Gave 1,500 XLM")).toBeVisible();
  await expect(page.getByText("got 300 USDC")).toBeVisible();
  await page
    .getByRole("button", { name: "Follow the USDC of this trade" })
    .click();
  await expect(card(page, short(LANDLORD))).toBeVisible();
  await expect(page.getByText("280 USDC")).toBeVisible();
});

test("a reported account is called out, with what it did", async ({ page }) => {
  await page.goto(
    `/account/${TRADER}?tab=flow&asset=USDC-${USDC.asset_issuer}`,
  );
  await expect(page.getByText("Reported", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "1 payment" }).click();
  await expect(
    page.getByRole("dialog").getByText("Took rent for a room"),
  ).toBeVisible();
});

test("the trail works without any names", async ({ page }) => {
  await page.route(LABELS, (route) => route.abort());
  await page.goto(`/account/${ME}?tab=flow`);
  await page.getByRole("button", { name: "Follow the largest" }).click();
  await expect(card(page, short(EXCHANGE))).toBeVisible();
});

test("the mark on a name in a card is as wide as the name", async ({
  page,
}) => {
  await page.goto(`/account/${ME}?tab=flow`);
  const name = page.locator(`[data-address="${BOSS}"]`).first();
  const mark = await name.boundingBox();
  const last = await name.locator("> :last-child").boundingBox();
  expect(mark!.x + mark!.width - last!.x - last!.width).toBeLessThan(8);
});

test("the payments behind a card lead to their transactions", async ({
  page,
}) => {
  await page.goto(`/account/${ME}?tab=flow`);
  await page.getByRole("button", { name: "2 payments" }).click();
  const list = page.getByRole("dialog");
  await expect(list.getByText(TRADER)).toBeVisible();
  const rows = list.getByRole("listitem");
  await expect(rows).toHaveText([/^500 XLM/, /^1,000 XLM/]);
  await expect(rows.first().getByRole("link")).toHaveAttribute(
    "href",
    `/tx/${PAYMENTS[5].transaction_hash}`,
  );
});

test("an address made to look like another one is called out", async ({
  page,
}) => {
  await page.goto(`/account/${ME}?tab=flow`);
  await expect(page.getByText("Look-alike")).toHaveCount(1);
  // both of the two read differently once they are next to each other
  await expect(page.getByText("GAGQ253X...O53Q3Y7Y")).toBeVisible();
  await expect(page.getByText("GAGQ2DIN...BUGQ3Y7Y")).toBeVisible();
});

test("an account that could not be loaded can be tried again", async ({
  page,
}) => {
  let isDown = true;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      isDown && route.request().url().includes(`/${FRIEND}/payments`)
        ? route.fulfill({ status: 503, body: "" })
        : route.fallback(),
    );
  }
  await page.goto(`/account/${ME}?tab=flow`);
  await card(page, short(FRIEND)).click();
  await expect(page.getByText("Could not load these payments")).toBeVisible();
  isDown = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(card(page, short(BROKER))).toBeVisible();
});

test("code that did not load is there after another try", async ({ page }) => {
  // twice, as in a browser that does not ask again until the page is new
  let failures = 2;
  await page.route(/\/assets\/money-flow-.*\.js$/, (route) =>
    failures-- > 0 ? route.abort() : route.fallback(),
  );
  await page.goto(`/account/${ME}?tab=flow`);
  await expect(page.getByText("Could not load the money flow.")).toBeVisible();
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(card(page, short(FRIEND))).toBeVisible();
  await expect(page).toHaveURL(`/account/${ME}?tab=flow`);
});

test("a transaction leads to where its money went", async ({ page }) => {
  await page.goto(`/tx/${PAYMENTS[2].transaction_hash}`);
  await page.getByRole("link", { name: "Follow this money" }).click();
  await expect(card(page, short(FRIEND))).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(card(page, short(BROKER))).toBeVisible();
  // the map ends with this payment; what the sender paid later is left out
  await expect(card(page, short(TRADER))).toBeHidden();
});

test("what an account did before it was closed can still be seen", async ({
  page,
}) => {
  await page.goto(`/account/${COPY}`);
  await expect(page.getByText("This account was closed on")).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText(["History", "Money flow"]);

  await page.getByRole("tab", { name: "Money flow" }).click();
  await expect(card(page, short(ME))).toBeVisible();
  // the rest went to another account when it was closed
  await expect(
    page.getByRole("listitem").filter({ has: card(page, short(LANDLORD)) }),
  ).toContainText("1.49 XLM");
});

test("an account without recent payments leads to its whole history", async ({
  page,
}) => {
  await page.goto(`/account/${USDC.asset_issuer}?tab=flow`);
  await expect(
    page.getByText(
      "There is no money to follow: this account has no payments in the last year or so.",
    ),
  ).toBeVisible();
  await page.getByRole("link", { name: "Full history" }).click();
  await expect(page).toHaveURL(`/account/${USDC.asset_issuer}?tab=history`);
});

test("where a trail back ends, older payments are not ruled out", async ({
  page,
}) => {
  await page.goto(`/account/${ME}?tab=flow`);
  await page
    .getByRole("button", { name: `Follow the money back to ${short(BOSS)}` })
    .click();
  await expect(
    page.getByText("No earlier XLM payment to this account was found."),
  ).toBeVisible();
});

test("on a phone the trail is a list that never scrolls sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/account/${ME}?tab=flow`);
  await page.getByRole("button", { name: "Follow the largest" }).click();
  await expect(page.getByText(THE_END)).toBeVisible();
  await expect(page.getByText("4,500 XLM sent")).toBeVisible();

  const boxes = await Promise.all(
    [short(FRIEND), short(BROKER), "Big Exchange"].map((who) =>
      card(page, who).boundingBox(),
    ),
  );
  for (const [i, box] of boxes.entries()) {
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    if (i > 0) {
      expect(box!.y).toBeGreaterThan(boxes[i - 1]!.y);
      expect(box!.x).toBeGreaterThan(boxes[i - 1]!.x);
    }
  }
  expect(await sideways(page)).toEqual([]);
});

test("the longest amounts fit a small phone too", async ({ page }) => {
  const token = { ...USDC, asset_code: "W".repeat(12) };
  const most = "922337203685.4775807";
  const records = [pay(BOSS, ME, most, token), pay(ME, FRIEND, most, token)];
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/payments")
        ? route.fulfill({
            json: {
              _embedded: {
                records: records.map((payment, index) => ({
                  ...PAYMENTS[index],
                  ...payment,
                })),
              },
            },
          })
        : route.fallback(),
    );
  }
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/account/${ME}?tab=flow`);
  await expect(card(page, short(FRIEND))).toBeVisible();
  expect(await sideways(page)).toEqual([]);
});

test("a map wider than the page keeps the newest account in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(`/account/${ME}?tab=flow`);
  await page.getByRole("button", { name: "Follow the largest" }).click();
  await expect(page.getByText(THE_END)).toBeInViewport({ ratio: 1 });
});

const ALL = {
  first_ledger: 2,
  last_ledger: 66200000,
  first_closed_at: "2015-09-30T17:15:54Z",
  last_closed_at: "2026-08-26T12:00:00Z",
  is_complete: true,
};
const AT = (number: number) => ({
  operation_id: PAYMENTS[number].id,
  closed_at: PAYMENTS[number].created_at,
});
const NOTHING = { total: "0", count: 0, party_count: 0, parties: [] };

const ENDS = {
  ...ALL,
  amount: "30000000000",
  count: 2,
  oldest: { closed_at: PAYMENTS[2].created_at },
  newest: { closed_at: PAYMENTS[5].created_at },
  step_count: 3,
  end_count: 2,
  ends: [
    {
      address: EXCHANGE,
      token: "XLM",
      amount: "24000000000",
      share: "24000000000",
      reason: "exchange",
    },
    {
      address: FRIEND,
      token: `USDC-${USDC.asset_issuer}`,
      amount: "1500000000",
      share: "6000000000",
      reason: "kept",
    },
  ],
};

/** Answers for ME and FRIEND as the table of all transfers does. */
async function withTable(
  page: Page,
  { ends, ledgers = ALL }: { ends?: object; ledgers?: object } = {},
) {
  const asked: URL[] = [];
  const party = (address: string, amount: string, count: number) => ({
    address,
    token: "XLM",
    amount,
    other_amount: amount,
    count,
    oldest: AT(2),
    newest: AT(5),
  });
  await page.route(TRAILS, (route) => {
    const url = new URL(route.request().url());
    asked.push(url);
    const [, , address, , payments] = url.pathname.split("/");
    if (payments === "payments") {
      const money = { token: "XLM", amount: "30000000000" };
      return route.fulfill({
        json: {
          ...ledgers,
          payments: [{ ...AT(2), sent: money, received: money }],
        },
      });
    }
    if (payments === "ends" && ends !== undefined) {
      return route.fulfill({ json: ends });
    }
    if (!url.pathname.endsWith("/flow")) {
      return route.fulfill({ status: 404, json: { error: "none" } });
    }
    const isMe = address === ME;
    const parties = isMe
      ? [party(FRIEND, "90000000000", 1234), party(TRADER, "10000000000", 2)]
      : [party(BROKER, "25000000000", 1)];
    const token = url.searchParams.get("token") ?? "XLM";
    const flow = {
      ...ledgers,
      token,
      tokens: ["XLM", `USDC-${USDC.asset_issuer}`],
      count: isMe ? 98765 : 1,
      oldest: AT(0),
      newest: AT(5),
      sent: {
        total: isMe ? "100000000000" : "25000000000",
        count: isMe ? 1236 : 1,
        party_count: isMe ? 702 : 1,
        parties,
      },
      received: NOTHING,
    };
    return route.fulfill({ json: flow });
  });
  return asked;
}

test("with the table, all payments are there at once", async ({ page }) => {
  const asked = await withTable(page);
  await page.goto(`/account/${ME}?tab=flow`);
  await expect(
    page.getByText("Based on all 98,765 payments and trades from Aug"),
  ).toBeVisible();
  await expect(page.getByText("Sent10,000 XLM")).toBeVisible();
  await expect(
    page.getByText("No XLM reached this account up to Aug 26"),
  ).toBeVisible();
  await expect(page.getByText("700 others got less than these.")).toBeVisible();

  await card(page, short(FRIEND)).click();
  await expect(card(page, short(BROKER))).toBeVisible();
  await expect(page.getByRole("button", { name: /^Read/ })).toHaveCount(0);
  expect(
    asked.filter(({ pathname }) => pathname === `/accounts/${FRIEND}/flow`),
  ).not.toEqual([]);

  await page.getByRole("button", { name: "1,234 payments" }).click();
  const list = page.getByRole("dialog");
  await expect(list.getByText("The newest 1 of 1,234.")).toBeVisible();
  await expect(list.getByRole("listitem").getByRole("link")).toHaveAttribute(
    "href",
    /^\/tx\/\d+-\d+$/,
  );
  await expect(list.getByRole("listitem")).toHaveText(/^3,000 XLM/);
});

test("the table on a phone never scrolls sideways", async ({ page }) => {
  await withTable(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/account/${ME}?tab=flow`);
  await expect(page.getByText("10,000 XLM sent")).toBeVisible();
  await expect(page.getByText("700 others got less than these.")).toBeVisible();
  expect(await sideways(page)).toEqual([]);
});

const ENDED = "Where it may have gone";

test("below the trail stands where the money of the account may have gone", async ({
  page,
}) => {
  const asked = await withTable(page, { ends: ENDS });
  await page.goto(`/account/${ME}?tab=flow`);
  const title = page.getByRole("heading", { name: ENDED });
  await expect(card(page, short(FRIEND))).toBeVisible();
  await expect(title).toBeHidden();

  await card(page, short(FRIEND)).click();
  await expect(title).toBeVisible();
  await expect(
    page.getByText("followed through 3 later payments and trades"),
  ).toBeVisible();
  await expect(page.getByText("in 2 payments from")).toBeVisible();
  await expect(page.getByText("one way to read it, not proof")).toBeVisible();
  await expect(page.getByText("only a part of it")).toBeHidden();
  const rows = page.getByRole("table").getByRole("row");
  await expect(rows.nth(1)).toContainText("Big Exchange");
  await expect(rows.nth(1)).toContainText("2,400 XLM80%Reached an exchange");
  await expect(rows.nth(2)).toContainText("150 USDC20%Not sent on by Aug 26");

  // the next cards are about the money of others too, and this is not
  await card(page, short(BROKER)).click();
  await expect(page.getByText("not only this money").first()).toBeVisible();
  await expect(title).toBeVisible();
  const ends = asked.filter(({ pathname }) => pathname.endsWith("/ends"));
  expect(ends.length).toBeGreaterThan(0);
  for (const { pathname, searchParams } of ends) {
    expect(pathname).toBe(`/accounts/${ME}/flow/ends`);
    expect(searchParams.get("with")).toBe(FRIEND);
    expect(searchParams.get("token")).toBe("XLM");
  }
});

test("a trail that stopped or was cut says so", async ({ page }) => {
  const [exchange] = ENDS.ends;
  await withTable(page, {
    ends: {
      ...ENDS,
      is_complete: false,
      step_count: 0,
      end_count: 1,
      ends: [exchange],
    },
  });
  await page.goto(`/account/${ME}?tab=flow`);
  await card(page, short(FRIEND)).click();
  await expect(
    page.getByText("From there it was not followed further."),
  ).toBeVisible();
  await expect(page.getByText("only a part of it")).toBeVisible();
  await expect(page.getByText("No later payment")).toBeHidden();
});

test("a payment that nobody followed to its end leaves the trail as it is", async ({
  page,
}) => {
  await withTable(page);
  await page.goto(`/account/${ME}?tab=flow`);
  const answer = page.waitForResponse(/\/flow\/ends/);
  await card(page, short(FRIEND)).click();
  await answer;
  await expect(card(page, short(BROKER))).toBeVisible();
  await expect(page.getByText(ENDED)).toBeHidden();
});

test("a trail that did not load can be asked for again", async ({ page }) => {
  await withTable(page, { ends: ENDS });
  let isDown = true;
  await page.route(/\/flow\/ends/, (route) =>
    isDown ? route.fulfill({ status: 503, body: "" }) : route.fallback(),
  );
  await page.goto(`/account/${ME}?tab=flow`);
  await card(page, short(FRIEND)).click();
  await expect(
    page.getByText("Could not load where the money may have gone"),
  ).toBeVisible({ timeout: 20_000 });
  isDown = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await expect(page.getByRole("heading", { name: ENDED })).toBeVisible();
});

test("payments that are newer than the table come from Horizon", async ({
  page,
}) => {
  await withTable(page, {
    ends: ENDS,
    ledgers: { ...ALL, last_ledger: 66175999 },
  });
  await page.goto(`/tx/${PAYMENTS[2].transaction_hash}`);
  await page.getByRole("link", { name: "Follow this money" }).click();
  await expect(page.getByText("Sent3,000 XLM")).toBeVisible();
  await expect(card(page, short(BROKER))).toBeVisible();
  await expect(page.getByText("Not among the payments")).toBeHidden();
  await expect(page.getByText(ENDED)).toBeHidden();
});

test("nothing is counted as none while another token loads", async ({
  page,
}) => {
  await withTable(page);
  let answer = () => {};
  const isAsked = new Promise<void>((resolve) => (answer = resolve));
  await page.route(/\/flow\?.*token=USDC/, async (route) => {
    await isAsked;
    return route.fallback();
  });
  await page.goto(`/account/${ME}?tab=flow`);
  await expect(page.getByText("Sent10,000 XLM")).toBeVisible();
  await page.getByRole("button", { name: "USDC" }).click();
  await expect(page.getByText("Sent10,000 XLM")).toBeHidden();
  await expect(page.getByText("Sent", { exact: true })).toBeVisible();
  await expect(page.getByText(/(Sent|Received)0/)).toHaveCount(0);
  answer();
  await expect(page.getByText("Sent10,000 USDC")).toBeVisible();
});

test("on a phone the places load in the shape they will have", async ({
  page,
}) => {
  await withTable(page, { ends: ENDS });
  await page.route(/\/flow\/ends/, () => {}); // never answers
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/account/${ME}?tab=flow`);
  await card(page, short(FRIEND)).click();
  await expect(page.getByRole("heading", { name: ENDED })).toBeVisible();
  await expect(page.getByText("Last seen at")).toBeHidden();
  expect(await sideways(page)).toEqual([]);
});
