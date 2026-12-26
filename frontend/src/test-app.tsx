import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { labelsQuery, NO_LABELS, type Labels } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { createQueryClient } from "@/lib/queries";

/** Renders a piece of the app inside what the app mounts at its root. */
export function renderInApp(
  node: ReactNode,
  labels: Labels = NO_LABELS,
  path = "/",
) {
  const client = createQueryClient();
  client.setQueryData(labelsQuery(ACTIVE_NETWORK).queryKey, labels);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <TooltipProvider>{node}</TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
