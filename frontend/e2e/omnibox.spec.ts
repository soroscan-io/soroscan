import { expect, test, type Page } from "@playwright/test";
import { blockLiveHosts } from "./hermetic";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";

const box = (page: Page) => page.getByRole("dialog", { name: "Search" });

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
});

test("slash opens the search anywhere and enter jumps to the entity", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("/");
  await expect(box(page)).toBeVisible();

  await box(page).getByRole("combobox").fill("64090000");
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL("/ledger/64090000");
  await expect(
    page.getByRole("heading", { name: "Ledger 64,090,000" }),
  ).toBeVisible();
  await expect(box(page)).toHaveCount(0);
});

test("escape closes one thing at a time", async ({ page }) => {
  await page.goto("/ledger/5");
  await page.getByRole("button", { name: "Ask Soroscan AI" }).click();
  const chat = page.getByRole("dialog", { name: "Soroscan AI" });
  await page.keyboard.press("Control+k");
  await expect(box(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await expect(chat).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chat).toHaveCount(0);
});

test("a slash inside of a field stays a slash", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Search" }).pressSequentially("a/");
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveValue(
    "a/",
  );
  await expect(box(page)).toHaveCount(0);
});

test("the header search button opens the search, which remembers recents", async ({
  page,
}) => {
  await page.goto("/ledger/5");
  const opener = page.getByRole("banner").getByRole("button", {
    name: /^Search/,
  });
  await opener.click();
  // before anything was looked up there are examples of what can be
  await expect(box(page)).toContainText("an address that starts with G");
  await box(page).getByRole("combobox").fill(G);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/account/${G}`);

  await opener.click();
  await expect(box(page).getByText("Recent")).toBeVisible();
  await expect(box(page).getByRole("option")).toHaveText([/GADQ\.\.\.OZPI/]);

  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
});

for (const stored of ["null", "{", '[{"type":"tx","value":"<b>"},7]']) {
  test(`recents that are broken never crash the app: ${stored}`, async ({
    page,
  }) => {
    await page.goto("/");
    await page.evaluate((text) => {
      localStorage.setItem("soroscan.recent-searches", text);
    }, stored);
    await page.keyboard.press("/");

    await expect(box(page)).toContainText("an address that starts with G");
    await expect(box(page).getByText("Recent")).toHaveCount(0);
  });
}
