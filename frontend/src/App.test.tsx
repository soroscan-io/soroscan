import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { TooltipProvider } from "@/components/ui/tooltip";
import { resetFailoverState } from "@/lib/failover";

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderApp() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

test("renders the app shell while offline", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("offline"))),
  );

  renderApp();

  expect(screen.getByRole("link", { name: "soroscan" })).toBeDefined();
});

test("the newest ledger is the one that rpc knows first", async () => {
  const known = Array.from({ length: 3 }, (_, index) => ({
    sequence: 55443320 - index,
    hash: "ab".repeat(32),
    closed_at: new Date(1_000_000 - index * 5000).toISOString(),
    successful_transaction_count: 40,
    failed_transaction_count: 10,
    operation_count: 60,
    protocol_version: 30,
    paging_token: String(index),
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes("/ledgers?")) {
        return Response.json({ _embedded: { records: known } });
      }
      const request = JSON.parse(String(init?.body)) as { id: number };
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: request.id,
          result: {
            status: "healthy",
            latestLedger: 55443322,
            latestLedgerCloseTime: 1,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1,
            ledgerRetentionWindow: 120960,
          },
        }),
        { status: 200 },
      );
    }),
  );

  renderApp();

  // its digits come in one after the other
  const isNewest = (_: string, node: Element | null) =>
    node?.tagName === "DD" && node.textContent.startsWith("55,443,322");
  expect(await screen.findByText(isNewest)).toBeDefined();
  expect(await screen.findByText("55,443,320")).toBeDefined();
});

test("a url with a broken escape still shows the site", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("offline"))),
  );
  window.history.pushState(null, "", "/tx/%zz");
  window.dispatchEvent(new PopStateEvent("popstate"));

  renderApp();

  expect(await screen.findByRole("banner")).toBeDefined();
  expect(screen.queryByText(/unexpected application error/i)).toBeNull();
});
