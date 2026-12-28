import { expect, test, type Page } from "@playwright/test";
import { accountOf, blockLiveHosts, contractOf, wait } from "./hermetic";

const ACCOUNT = accountOf(1);
const PATH = `/account/${ACCOUNT}`;
const TITLE = "Example Exchange account - Soroscan";

const HEAD = `<title>${TITLE}</title>
    <meta name="description" content="It holds 12 XLM." />
    <meta property="og:title" content="${TITLE}" />
    <meta data-page property="og:url" content="https://soroscan.io${PATH}" />
    <meta property="og:image" content="https://soroscan.io/preview${PATH}.png" />
    <link rel="canonical" href="https://soroscan.io${PATH}" />`;

const FACTS = `<div id="facts">
<nav><a href="/"><bdi>Soroscan</bdi></a> <a href="/contracts"><bdi>Contracts</bdi></a></nav>
<main>
<h1><bdi>Example Exchange account</bdi></h1>
<p>It holds 12 XLM.</p>
<p>${ACCOUNT}</p>
<h2>Contracts</h2>
<ul><li><a href="/contract/${contractOf(1)}"><bdi>Swap router</bdi></a>: 5 calls</li></ul>
<dl><dt>In use since</dt><dd>Mar 2024</dd></dl>
</main>
</div>`;

/** Lets the page come as the server fills it in. */
async function fillIn(page: Page) {
  await page.route(`**${PATH}`, async (route) => {
    const response = await route.fetch();
    const built = await response.text();
    const body = built
      .replace(/<!-- page:.*<!-- \/page -->/s, () => HEAD)
      .replace('<div id="root"></div>', () => `<div id="root">${FACTS}</div>`);
    await route.fulfill({ response, body });
  });
}

const contentOf = (page: Page, selector: string) =>
  page.locator(selector).getAttribute("content");

test("the built page has one place for the head and one for the facts", async ({
  request,
}) => {
  const page = await (await request.get("/")).text();
  for (const mark of [
    "<!-- page:",
    "<!-- /page -->",
    '<div id="root"></div>',
  ]) {
    expect(page.split(mark), mark).toHaveLength(2);
  }
});

test("nobody sees the facts turn into the app", async ({ page }) => {
  const [mayRun, run] = wait();
  await blockLiveHosts(page);
  await fillIn(page);
  await page.route("**/assets/*.js", async (route) => {
    await mayRun;
    await route.fallback();
  });
  await page.goto(PATH, { waitUntil: "commit" });

  const facts = page.locator("#facts");
  await expect(facts).toBeAttached();
  await expect(facts).toBeHidden();
  // long enough for the style to come and for a frame to be drawn with it
  await page.waitForTimeout(300);
  const painted = await page.evaluate(
    () => performance.getEntriesByName("first-contentful-paint").length,
  );
  expect(painted).toBe(0);

  run();
  await expect(page.getByRole("banner")).toBeVisible();
  await expect(facts).toHaveCount(0);
});

test("what the server wrote about a page stays as long as it is open", async ({
  page,
}) => {
  await blockLiveHosts(page);
  await fillIn(page);
  const titles: string[] = [];
  await page.exposeFunction("keepTitle", (title: string) => {
    titles.push(title);
  });
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const { keepTitle } = window as unknown as {
        keepTitle: (title: string) => void;
      };
      keepTitle(document.title);
    }).observe(document, { subtree: true, childList: true });
  });
  await page.goto(PATH);
  const contracts = page.getByRole("banner").getByRole("link", {
    name: "Contracts",
  });
  await expect(contracts).toBeVisible();
  await expect(page).toHaveTitle(TITLE);
  expect(new Set(titles.filter(Boolean))).toEqual(new Set([TITLE]));
  expect(await contentOf(page, 'meta[name="description"]')).toBe(
    "It holds 12 XLM.",
  );

  await contracts.click();
  await expect(page).toHaveTitle("Most used contracts on Stellar - Soroscan");
  expect(await contentOf(page, 'meta[property="og:url"]')).toBe(
    "https://soroscan.io/contracts",
  );
  expect(await contentOf(page, 'meta[property="og:image"]')).toBe(
    "https://soroscan.io/og-image.png",
  );
  await expect(page.locator("meta[data-page]")).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveTitle(/^Account GA.* - Soroscan$/);
});

for (const [colorScheme, background, text, link] of [
  ["light", "rgb(239, 238, 235)", "rgb(39, 38, 36)", "rgb(18, 79, 154)"],
  ["dark", "rgb(19, 19, 22)", "rgb(228, 228, 231)", "rgb(108, 176, 255)"],
] as const) {
  test(`without javascript the facts are there to read, ${colorScheme}`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      colorScheme,
      viewport: { width: 360, height: 800 },
    });
    const page = await context.newPage();
    await blockLiveHosts(page);
    await fillIn(page);
    await page.goto(PATH);

    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText("Example Exchange account");
    await expect(page.getByText("It holds 12 XLM.")).toBeVisible();
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      background,
    );
    await expect(heading).toHaveCSS("color", text);
    const router = page.getByRole("link", { name: "Swap router" });
    await expect(router).toHaveCSS("color", link);
    // an address has no place to break, and stays on a small screen all the same
    await expect(page.getByText(ACCOUNT)).toBeVisible();
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    expect(width).toBe(360);
    await expect(page.locator("noscript p")).toBeVisible();

    await router.click();
    await expect(page).toHaveURL(`/contract/${contractOf(1)}`);
    await context.close();
  });
}
