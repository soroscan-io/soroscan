import { expect, test, type Page } from "@playwright/test";
import { blockLiveHosts, HORIZON_PROVIDERS } from "./hermetic";

// nobody answers, so the page stays as it is while it loads: the numbers are
// on their way, and what they mean can already be read
test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, () => {});
  }
  await page.goto(`/tx/${"ab".repeat(32)}`);
});

const hint = (page: Page) =>
  page.getByRole("button", { name: "What is this?" }).first();

const explanation = (page: Page) => page.getByRole("tooltip");

test("an explanation opens for a mouse, and pressing does not close it", async ({
  page,
}) => {
  await hint(page).hover();
  await expect(explanation(page)).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(400);
  await expect(explanation(page)).toBeVisible();

  await page.mouse.move(0, 0);
  await expect(explanation(page)).toHaveCount(0);

  // pressed at once, before pointing at it has opened it
  await hint(page).click();
  await expect(explanation(page)).toBeVisible();
});

test("an explanation opens and closes with the keyboard", async ({ page }) => {
  await hint(page).focus();
  await expect(explanation(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(explanation(page)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(explanation(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(hint(page)).not.toBeFocused();
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a tap opens an explanation, and the next one closes it", async ({
    page,
  }) => {
    for (const isOpen of [true, false, true]) {
      await hint(page).tap();
      await page.waitForTimeout(400);
      await expect(explanation(page)).toHaveCount(isOpen ? 1 : 0);
    }
    await expect(explanation(page)).toBeInViewport({ ratio: 1 });

    await page.getByRole("contentinfo").tap({ position: { x: 5, y: 5 } });
    await expect(explanation(page)).toHaveCount(0);
  });
});
