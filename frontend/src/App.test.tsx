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

  expect(
    screen.getByRole("heading", { level: 1, name: "soroscan" }),
  ).toBeDefined();
});

test("shows network health when rpc responds", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: RequestInit) => {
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

  expect(await screen.findByText("network healthy")).toBeDefined();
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
