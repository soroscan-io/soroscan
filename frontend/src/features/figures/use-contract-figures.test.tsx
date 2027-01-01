import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { figuresQuery, valueQuery } from "@/lib/figure-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import { useContractFigures } from "./use-contract-figures";

const ID = "CVAULT";
const AT = new Date().toISOString();

test("counts again only when something else was read", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { enabled: false } },
  });
  client.setQueryData(figuresQuery(ACTIVE_NETWORK, [ID]).queryKey, [
    {
      contract: ID,
      takenAt: AT,
      kind: "pool",
      tokens: [{ asset: "XLM", amount: 5n }],
    },
  ]);
  const values = [
    {
      at: AT,
      parts: [{ contract: ID, asset: "XLM", amount: 5n, usd: 10_000_000n }],
      unpriced: [],
    },
  ];
  client.setQueryData(valueQuery(ACTIVE_NETWORK, [ID]).queryKey, values);
  client.setQueryData(valueQuery(ACTIVE_NETWORK, [ID], 30).queryKey, values);
  const { result, rerender } = renderHook(() => useContractFigures(ID), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const { days, prices } = result.current.value;
  expect(days).toHaveLength(1);
  rerender();
  expect(result.current.value.days).toBe(days);
  expect(result.current.value.prices).toBe(prices);
});
