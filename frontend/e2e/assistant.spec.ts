import { expect, test, type Page, type Route } from "@playwright/test";
import { activityOf, blockLiveHosts } from "./hermetic";

const ASSISTANT = "https://api.soroscan.io/ai/v1/ask";
const CONTRACT = "CDL74RF5BLYR2YBLCCI7F5FB6TPSCLKEJUBSD2RSVWZ4YHF3VMFAIGWA";
const PHRASE =
  "abandon ability able about above absent absorb abstract absurd abuse access accident";

interface Ref {
  kind: string;
  id: string;
}

interface Question {
  network: string;
  question: string;
  context?: Ref & { tab?: string };
  page_text?: string;
  history?: Array<{
    question: string;
    answer: string;
    about: Ref[];
    page?: Ref;
  }>;
}

// answers in order and keeps what was asked; the last answer repeats
async function answerWith(
  page: Page,
  answers: Array<(route: Route) => Promise<void>>,
): Promise<Question[]> {
  const asked: Question[] = [];
  await page.route(ASSISTANT, (route) => {
    asked.push(route.request().postDataJSON() as Question);
    return answers[Math.min(asked.length, answers.length) - 1](route);
  });
  return asked;
}

const saying = (body: object) => (route: Route) =>
  route.fulfill({
    json: body,
    headers: { "access-control-allow-origin": "*" },
  });

async function ask(page: Page, question: string) {
  await page.getByLabel("Ask a question").fill(question);
  await page.getByRole("button", { name: "Send" }).click();
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
});

test("an answer is about the open page and links into it", async ({ page }) => {
  const asked = await answerWith(page, [
    saying({
      summary: "A farming contract.",
      highlights: ["Most calls are plant."],
      caveats: ["Only recent calls were read."],
      entities: [{ kind: "contract", id: CONTRACT, network: "mainnet" }],
      view: { kind: "contract", id: CONTRACT, tab: "invocations" },
    }),
  ]);
  await page.goto(`/contract/${CONTRACT}`);
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  const chat = page.getByRole("dialog", { name: "Soroscan AI" });
  await chat
    .getByRole("button", { name: "What does this contract do?" })
    .click();

  await expect(chat.getByText("A farming contract.")).toBeVisible();
  await expect(chat.getByText("Most calls are plant.")).toBeVisible();
  await expect(chat.getByText("Only recent calls were read.")).toBeVisible();
  await expect(
    chat.getByRole("link", { name: "View all invocations" }),
  ).toHaveAttribute("href", `/contract/${CONTRACT}?tab=invocations`);
  expect(asked).toEqual([
    {
      network: "mainnet",
      question: "What does this contract do?",
      context: { kind: "contract", id: CONTRACT },
      page_text: expect.stringContaining(CONTRACT) as string,
    },
  ]);
});

test("a question on the page opens the chat and is answered there", async ({
  page,
}) => {
  const asked = await answerWith(page, [
    saying({ summary: "A quiet ledger.", entities: [] }),
  ]);
  await page.goto("/ledger/5");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await page
    .getByRole("button", { name: "Using this page as context" })
    .click();
  await page.keyboard.press("Escape");
  const question = "What stands out in this ledger?";
  await page.getByRole("main").getByRole("button", { name: question }).click();

  const chat = page.getByRole("dialog", { name: "Soroscan AI" });
  await expect(chat.getByText("A quiet ledger.")).toBeVisible();
  expect(asked).toHaveLength(1);
  // the page counts again, and the offered questions are no part of it
  expect(asked[0]).toMatchObject({
    question,
    context: { kind: "ledger", id: "5" },
  });
  expect(asked[0].page_text).not.toContain(question);
});

test("a page about many things is sent as what can be read on it", async ({
  page,
}) => {
  const asked = await answerWith(page, [saying({ summary: "The farm." })]);
  await page.route("https://api.soroscan.io/contracts/activity*", (route) =>
    route.fulfill({
      json: activityOf("week", [
        { contract: CONTRACT, name: "plant", calls: 900, before: 300 },
      ]),
    }),
  );
  await page.goto("/contracts?tab=7d");
  await expect(page.getByText("each at least once")).toBeVisible();
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await ask(page, "Which contract is used the most?");

  await expect(page.getByText("The farm.")).toBeVisible();
  expect(asked).toEqual([
    {
      network: "mainnet",
      question: "Which contract is used the most?",
      page_text: expect.stringMatching(
        new RegExp(
          `^Contracts\n.*7 days \\(open\\).*${CONTRACT}.*plant.*6,300`,
          "s",
        ),
      ),
    },
  ]);
});

test("a page the reader ignores is not sent", async ({ page }) => {
  const asked = await answerWith(page, [saying({ summary: "A trustline." })]);
  await page.goto(`/contract/${CONTRACT}`);
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await page
    .getByRole("button", { name: "Using this page as context" })
    .click();
  await ask(page, "What is a trustline?");

  await expect(page.getByText("A trustline.")).toBeVisible();
  expect(asked[0].context).toBeUndefined();
  expect(asked[0].page_text).toBeUndefined();
});

test("the conversation follows the reader to another page", async ({
  page,
}) => {
  const asked = await answerWith(page, [
    saying({
      summary: "Mostly farming calls.",
      entities: [{ kind: "ledger", id: "5", network: "mainnet" }],
      view: { kind: "contract", id: CONTRACT, tab: "invocations" },
    }),
    saying({
      summary: "A farming contract.",
      entities: [{ kind: "contract", id: CONTRACT, network: "mainnet" }],
    }),
    saying({ summary: "A permission to hold a token.", entities: [] }),
  ]);
  await page.goto("/ledger/5");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await ask(page, "What is notable here?");
  const chat = page.getByRole("dialog", { name: "Soroscan AI" });
  await chat.getByRole("link", { name: "View all invocations" }).click();
  await chat
    .getByRole("button", { name: "What does this contract do?" })
    .click();
  await expect(chat.getByText("A farming contract.")).toBeVisible();
  await expect(
    chat.getByRole("link", { name: "5", exact: true }),
  ).toBeVisible();

  await page.getByRole("banner").getByRole("link").first().click();
  await ask(page, "What is a trustline?");
  await expect(chat.getByText("A permission to hold a token.")).toBeVisible();

  const ledger = { kind: "ledger", id: "5" };
  const contract = { kind: "contract", id: CONTRACT };
  expect(asked[1].context).toEqual({ ...contract, tab: "invocations" });
  expect(asked[2].context).toBeUndefined();
  expect(asked[2].history).toEqual([
    {
      question: "What is notable here?",
      answer: "Mostly farming calls.",
      about: [ledger],
      page: ledger,
    },
    {
      question: "What does this contract do?",
      answer: "A farming contract.",
      about: [contract],
      page: contract,
    },
  ]);
});

test("a long wait says that the answer is still coming", async ({ page }) => {
  let answer = () => {};
  const isReady = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await answerWith(page, [
    async (route) => {
      await isReady;
      await saying({ summary: "It moved to a new contract." })(route);
    },
  ]);
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await ask(page, "Where did the money go?");

  const chat = page.getByRole("dialog", { name: "Soroscan AI" });
  const stillDigging = chat.getByText("Still digging");
  await expect(chat.getByLabel("Thinking")).toBeVisible();
  await page.clock.runFor(5000);
  await expect(stillDigging).toBeHidden();
  await page.clock.runFor(1500);
  await expect(stillDigging).toBeVisible();

  answer();
  await expect(chat.getByText("It moved to a new contract.")).toBeVisible();
  await expect(stillDigging).toBeHidden();
});

test("a recovery phrase is refused, a long question is not", async ({
  page,
}) => {
  const asked = await answerWith(page, [saying({ summary: "Somebody else." })]);
  await page.goto("/");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await ask(page, PHRASE);
  await expect(
    page.getByText("This looks like a recovery phrase."),
  ).toBeVisible();
  await expect(page.getByLabel("Ask a question")).toHaveValue("");
  expect(asked).toEqual([]);

  const question =
    "What's the biggest payment this account made in the last month and who got it?";
  await page.getByLabel("Ask a question").pressSequentially(question);
  await expect(page.getByLabel("Ask a question")).toHaveValue(question);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Somebody else.")).toBeVisible();
  expect(asked.map((sent) => sent.question)).toEqual([question]);
});

test("a question stays in its field until it was checked", async ({ page }) => {
  let load = () => {};
  const isLoaded = new Promise<void>((resolve) => {
    load = resolve;
  });
  await page.route("**/phrase-words*", async (route) => {
    await isLoaded;
    await route.continue();
  });
  await answerWith(page, [saying({ summary: "Somebody else." })]);
  await page.goto("/");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  const question =
    "What's the biggest payment this account made in the last month and who got it?";
  await ask(page, question);
  await expect(page.getByLabel("Ask a question")).toHaveValue(question);
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();

  load();
  await expect(page.getByText("Somebody else.")).toBeVisible();
  await expect(page.getByLabel("Ask a question")).toHaveValue("");
});

test("a warning goes with the chat it was given in", async ({ page }) => {
  await answerWith(page, [saying({ summary: "It closed at noon." })]);
  await page.goto("/ledger/5");
  const opener = page.getByRole("button", { name: "Ask Soroscan AI" });
  await opener.click();
  await ask(page, "When did this close?");
  await expect(page.getByText("It closed at noon.")).toBeVisible();
  await ask(page, PHRASE);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);

  await ask(page, PHRASE);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Ask a question")).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a new chat forgets the conversation", async ({ page }) => {
  const asked = await answerWith(page, [
    saying({ summary: "It closed at noon." }),
  ]);
  await page.goto("/ledger/5");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await ask(page, "When did this close?");
  await expect(page.getByText("It closed at noon.")).toBeVisible();
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByText("It closed at noon.")).toBeHidden();
  await ask(page, "How busy was it?");

  await expect(page.getByText("It closed at noon.")).toBeVisible();
  expect(asked[1].history).toBeUndefined();
});

test("a failed answer can be asked again", async ({ page }) => {
  const asked = await answerWith(page, [
    (route) =>
      route.fulfill({
        status: 502,
        json: { error: "could not analyze that" },
        headers: { "access-control-allow-origin": "*" },
      }),
    saying({ summary: "It closed at noon." }),
  ]);
  await page.goto("/ledger/5");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await ask(page, "When did this close?");
  await expect(
    page.getByText("The analysis service could not answer that."),
  ).toBeVisible();
  await page
    .getByRole("dialog", { name: "Soroscan AI" })
    .getByRole("button", { name: "Try again" })
    .click();

  await expect(page.getByText("It closed at noon.")).toBeVisible();
  expect(asked[1]).toEqual(asked[0]);
});
