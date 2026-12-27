import { expect, test, type Page } from "@playwright/test";
import { blockLiveHosts, labelWith } from "./hermetic";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const HASH = "a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4";
const USDC = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const SECRET = "SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X";

const field = (page: Page) => page.getByRole("combobox", { name: "Search" });

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
});

test("search routes a G address to the account page", async ({ page }) => {
  await page.goto("/");
  await field(page).fill(G);
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(`/account/${G}`);
  await expect(
    page.getByRole("heading", { name: "Account", exact: true }),
  ).toBeVisible();
  // an entity page identifies itself in full, the way the tx page does
  await expect(page.getByText(G)).toBeVisible();
});

test("search routes a ledger number and keeps the testnet param", async ({
  page,
}) => {
  await page.goto("/?network=testnet");
  await expect(page.getByRole("button", { name: "Switch network" })).toHaveText(
    "Testnet",
  );

  await field(page).fill("64,090,000");
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL("/ledger/64090000?network=testnet");
  await expect(
    page.getByRole("heading", { name: "Ledger 64,090,000" }),
  ).toBeVisible();
});

test("a name of a token leads to the well known one first", async ({
  page,
}) => {
  await page.goto("/");
  await field(page).fill("usdc");

  await expect(page.getByRole("option")).toHaveText([
    /USDC\s*by.*GA5Z\.\.\.KZVN/,
    "All tokens named USDC",
  ]);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/asset/USDC-${USDC}`);
});

test("small letters lead to the token that is written with both", async ({
  page,
}) => {
  await page.goto("/");
  await field(page).fill("yxlm");
  await expect(page.getByRole("option")).toHaveText([
    /yXLM\s*by.*GARD\.\.\.5T55/,
    "All tokens named yXLM",
  ]);
});

test("on a test network no token is well known", async ({ page }) => {
  await page.goto("/?network=testnet");
  await field(page).fill("usdc");
  await expect(page.getByRole("option")).toHaveText(["All tokens named USDC"]);
});

const EXCHANGE = {
  address: G,
  name: "Big Exchange",
  kind: "exchange",
  source: "https://github.com/soroscan-io/address-labels",
};

test("finds an account by the name it is known by", async ({ page }) => {
  await labelWith(page, { names: [EXCHANGE] });
  await page.goto("/");
  await field(page).fill("big ex");
  await expect(page.getByRole("option")).toHaveText([
    /Big Exchange.*GADQ\.\.\.OZPI.*Exchange/,
  ]);
  await page.getByRole("option").click();
  await expect(page).toHaveURL(`/account/${G}`);
});

test("a project comes before the addresses of the same name", async ({
  page,
}) => {
  await labelWith(page, {
    names: [{ ...EXCHANGE, project: "big-exchange" }],
    projects: [
      {
        id: "big-exchange",
        name: "Big Exchange",
        kind: "exchange",
        about: "People buy and sell coins here.",
      },
    ],
  });
  await page.goto("/");
  await field(page).fill("big ex");
  await expect(page.getByRole("option")).toHaveText([
    /^Big Exchange\s*Project$/,
    /Big Exchange.*GADQ\.\.\.OZPI.*Exchange/,
  ]);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/project/big-exchange");
  await expect(
    page.getByRole("heading", { name: "Big Exchange", level: 1 }),
  ).toBeVisible();
});

test("a link from anywhere leads to what it is about, also elsewhere", async ({
  page,
}) => {
  await page.goto("/");
  await field(page).fill(`https://example.org/testnet/tx/${HASH}?tab=1`);
  await expect(page.getByRole("option")).toHaveText([/on Testnet$/]);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/tx/${HASH}?network=testnet`);
});

test("the keyboard edits the text, and brings back a list that was closed", async ({
  page,
}) => {
  await page.goto("/");
  await field(page).fill("4090000");
  await page.keyboard.press("Home");
  await page.keyboard.type("6");
  await expect(field(page)).toHaveValue("64090000");

  await page.keyboard.press("Escape");
  await expect(page.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/ledger/64090000");
});

test("a secret key leaves the field at once and goes nowhere", async ({
  page,
}) => {
  const sent: string[] = [];
  page.on("request", (request) =>
    sent.push(request.url() + (request.postData() ?? "")),
  );
  await page.goto("/");
  await field(page).fill(`my key is ${SECRET}`);

  await expect(page.getByText("This is a secret key")).toBeVisible();
  await expect(field(page)).toHaveValue("");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/");
  expect(sent.filter((request) => request.includes(SECRET))).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    SECRET,
  );
});

const BAD_WEBSITE = {
  domain: "bad.example",
  note: "Asks its visitors for their recovery phrase.",
  source: "https://github.com/soroscan-io/address-labels/issues/7",
};

for (const text of [
  "bad.example",
  "https://www.Bad.example/claim?to=1",
  "alice*bad.example",
]) {
  test(`says that this website was reported: ${text}`, async ({ page }) => {
    await labelWith(page, { domains: [BAD_WEBSITE] });
    await page.goto("/");
    await field(page).fill(text);

    const answer = page.getByRole("search").getByRole("status");
    await expect(answer).toHaveText(
      "The website bad.example was reported: Asks its visitors for their recovery phrase. Read the report",
    );
    await expect(answer.getByRole("link")).toHaveAttribute(
      "href",
      BAD_WEBSITE.source,
    );
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/");
    await expect(answer).toBeVisible();
  });
}

test("an address in a link of a reported website still has its page", async ({
  page,
}) => {
  await labelWith(page, { domains: [BAD_WEBSITE] });
  await page.goto("/");
  await field(page).fill(`https://bad.example/account/${G}`);

  await expect(page.getByRole("search").getByRole("status")).toContainText(
    "The website bad.example was reported",
  );
  await expect(page.getByRole("option")).toHaveText([/GADQ\.\.\.OZPI/]);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/account/${G}`);
});

const LEADS_NOWHERE = [
  ["hello world", "Nothing on Stellar looks like this"],
  ["GADQ...OZPI", "The middle part is missing"],
  [G.slice(0, -1), "This address is too short"],
  [`${G.slice(0, -1)}Q`, "This address has a typo"],
  [HASH.slice(1), "This hash is too short"],
  ["alice*example.org", "This is a name from example.org"],
  [
    "0x52908400098527886E0F7030069857D2E4169EE7",
    "This is an address of another blockchain",
  ],
];

for (const [text, reason] of LEADS_NOWHERE) {
  test(`says why this leads nowhere: ${text}`, async ({ page }) => {
    await page.goto("/");
    await field(page).fill(text);
    await expect(page.getByRole("search").getByRole("status")).toContainText(
      reason,
    );
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/");
    await expect(field(page)).toHaveValue(text);
  });
}
