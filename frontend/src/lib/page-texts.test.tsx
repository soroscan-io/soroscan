import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import cases from "./page-texts.cases.json";
import { ActionSummary } from "@/components/action-summary";
import { AssetLogo } from "@/components/asset-icon";
import { WebsiteNotice } from "@/components/website";
import { presentOperation } from "@/lib/activity";
import { formatGlance, formatLarge } from "@/lib/flow/text";
import {
  decimalToStroops,
  formatDecimalDisplay,
  truncateMiddle,
} from "@/lib/format";
import type { OperationRecord } from "@/lib/horizon/client";
import { identiconFace } from "@/lib/identicon";
import { fetchLabels, markOf } from "@/lib/labels";
import { CHECK, CROSS, ENTRIES } from "@/lib/pixel-drawings";
import { kindWord } from "@/lib/projects";
import { reportedWebsiteIn } from "@/lib/reported-websites";
import { renderInApp } from "@/test-app";

interface Page {
  path: string;
  title: string;
  /** missing where it is the one of the whole site */
  description?: string;
  /** missing where nothing is there to be found by a search */
  canonical?: string;
}

const PAGES: Page[] = cases.pages;
const OF_THE_SITE =
  "Explore Stellar and Soroban on-chain: transactions, accounts, assets, smart contracts, and ledgers, on mainnet, testnet, and futurenet.";

const isOfTestnet = ({ path }: Page) => path.includes("network=testnet");

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/labels.json")) {
      return Response.json(cases.list);
    }
    throw new TypeError("offline");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The app as it starts at an address, with nothing but the list to read. */
async function startAt(path: string) {
  window.history.replaceState(null, "", path);
  vi.resetModules();
  const [{ App }, { createQueryClient }, { TooltipProvider }] =
    await Promise.all([
      import("@/App"),
      import("@/lib/queries"),
      import("@/components/ui/tooltip"),
    ]);
  return () =>
    render(
      <QueryClientProvider client={createQueryClient()}>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </QueryClientProvider>,
    );
}

/** What stands in the head, in the way the cases say it. */
function headOf(path: string): Page {
  const contentOf = (selector: string) =>
    document.head.querySelector(selector)?.getAttribute("content") ?? undefined;
  const link = document.head.querySelector<HTMLLinkElement>(
    'link[rel="canonical"]',
  );
  const description = contentOf('meta[name="description"]');
  const isHidden = contentOf('meta[name="robots"]') === "noindex";
  expect(contentOf('meta[property="og:title"]')).toBe(document.title);
  expect(contentOf('meta[property="og:description"]')).toBe(description);
  return {
    path,
    title: document.title,
    ...(description === OF_THE_SITE ? {} : { description }),
    ...(isHidden ? {} : { canonical: link?.href }),
  };
}

test.each([
  ["mainnet", PAGES.filter((page) => !isOfTestnet(page))],
  ["testnet", PAGES.filter(isOfTestnet)],
])(
  "the head of each page on %s",
  async (_, pages) => {
    const show = await startAt(pages[0].path);
    const heads: Page[] = [];
    for (const page of pages) {
      document.head.innerHTML = "";
      window.history.pushState(null, "", page.path);
      act(() => window.dispatchEvent(new PopStateEvent("popstate")));
      const { unmount } = show();
      await vi
        .waitFor(() => expect(headOf(page.path)).toEqual(page))
        .catch(() => undefined); // all of them are compared at once below
      heads.push(headOf(page.path));
      unmount();
    }
    expect(heads).toEqual(pages);
  },
  60_000,
);

test.each(cases.operations)("$says", async ({ record, others = 0, says }) => {
  const labels = await fetchLabels("mainnet");
  const nameOf = (address: string) =>
    markOf(labels, address).known?.name ?? truncateMiddle(address);
  renderInApp(
    <ActionSummary
      op={presentOperation(record as unknown as OperationRecord)}
      opCount={others + 1}
    />,
    labels,
  );
  const sentence = screen.getByRole("paragraph");
  for (const place of sentence.querySelectorAll<HTMLElement>(
    "[data-address]",
  )) {
    place.replaceWith(nameOf(place.dataset.address!));
  }
  for (const place of sentence.querySelectorAll<HTMLElement>("[data-asset]")) {
    const [code, issuer] = place.dataset.asset!.split(":");
    // a sentence about trust names the issuer itself
    const isWhole = !issuer || record.type === "change_trust";
    place.replaceWith(isWhole ? code : `${code} by ${nameOf(issuer)}`);
  }
  expect(sentence.textContent.replace(/\s+/g, " ").trim()).toBe(says);
});

test.each(cases.websites)("the website in: $text", async ({ text, domain }) => {
  const labels = await fetchLabels("mainnet");
  expect(reportedWebsiteIn(labels, text)?.domain).toBe(domain);
});

test.each(cases.websiteNotices)("$says", async ({ whose, text, says }) => {
  const website = reportedWebsiteIn(await fetchLabels("mainnet"), text)!;
  const { container } = renderInApp(
    <WebsiteNotice website={website} whose={whose} />,
  );
  expect(container.textContent.replace(/\s+/g, " ")).toBe(
    `${says} Read the report`,
  );
});

test.each(cases.amounts)("$amount", ({ amount, exact, short, large }) => {
  const stroops = decimalToStroops(amount)!;
  expect(formatDecimalDisplay(amount)).toBe(exact);
  expect(formatGlance(stroops)).toBe(short);
  expect(formatLarge(stroops)).toBe(large);
});

// the pictures of shared links show all of these too
const drawn = (rows?: boolean[][]) =>
  rows?.map((row) => row.map((isFilled) => (isFilled ? "#" : ".")).join(""));

test.each(cases.faces)("the face of $address", ({ address, color, rows }) => {
  const face = identiconFace(address);
  expect(face?.color).toBe(color);
  expect(drawn(face?.rows)).toEqual(rows);
});

test.each(cases.tokenFaces)("the face of $code", ({ code, letter, color }) => {
  const { container } = renderInApp(<AssetLogo code={code} issuer="nobody" />);
  const face = container.querySelector<HTMLElement>("[data-glyph]");
  expect(face?.dataset.glyph).toBe(letter);
  expect(face?.style.background).toBe(color);
});

test("the drawings of a transaction and a ledger", () => {
  const { succeeded, failed, ledger } = cases.drawings;
  expect(drawn(CHECK)).toEqual(succeeded);
  expect(drawn(CROSS)).toEqual(failed);
  expect(drawn(ENTRIES)).toEqual(ledger);
});

test.each(cases.projectKinds)("a project that is $kind", ({ kind, says }) => {
  expect(kindWord(kind)).toBe(says);
});
