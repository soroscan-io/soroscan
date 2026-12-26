import { expect, test, type Page, type Route } from "@playwright/test";
import { blockLiveHosts } from "./hermetic";

const ASSISTANT = "https://api.soroscan.io/ai/v1/ask";
const CONTRACT = "CDL74RF5BLYR2YBLCCI7F5FB6TPSCLKEJUBSD2RSVWZ4YHF3VMFAIGWA";

interface Question {
  network: string;
  question: string;
  context?: { kind: string; id: string };
  history?: Array<{ question: string; answer: string }>;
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
      view: { kind: "contract", id: CONTRACT, tab: "invocations" },
    }),
  ]);
  await page.goto(`/contract/${CONTRACT}`);
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await page
    .getByRole("button", { name: "What does this contract do?" })
    .click();

  const chat = page.getByRole("dialog", { name: "Soroscan AI" });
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
});

test("a follow-up carries the subject and the answers before it", async ({
  page,
}) => {
  const asked = await answerWith(page, [
    saying({ summary: "It closed at noon." }),
    saying({ summary: "It held 5 operations." }),
  ]);
  await page.goto("/");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  await ask(page, "When did ledger 5 close?");
  await expect(page.getByText("It closed at noon.")).toBeVisible();
  await ask(page, "How busy was it?");
  await expect(page.getByText("It held 5 operations.")).toBeVisible();

  expect(asked[1].context).toEqual({ kind: "ledger", id: "5" });
  expect(asked[1].history).toEqual([
    { question: "When did ledger 5 close?", answer: "It closed at noon." },
  ]);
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
  await page.getByRole("button", { name: "Try again" }).click();

  await expect(page.getByText("It closed at noon.")).toBeVisible();
  expect(asked[1]).toEqual(asked[0]);
});
