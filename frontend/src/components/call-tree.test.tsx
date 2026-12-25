import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import type { TraceCall } from "@/lib/tx-trace";
import { CallTree } from "./call-tree";
import { TooltipProvider } from "./ui/tooltip";

const HOLDER = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";

function burnOf(assetTopic: string): TraceCall {
  return {
    fn: "burn",
    args: [],
    calls: [],
    seq: 0,
    events: [
      {
        seq: 0,
        topics: [
          { kind: "text", type: "sym", text: "burn" },
          { kind: "address", type: "address", address: HOLDER },
          { kind: "text", type: "str", text: assetTopic },
        ],
        data: { kind: "text", type: "i128", text: "10000000" },
      },
    ],
  };
}

function textOf(call: TraceCall): string {
  const { container } = render(
    <MemoryRouter>
      <TooltipProvider>
        <CallTree calls={[call]} />
      </TooltipProvider>
    </MemoryRouter>,
  );
  return container.textContent;
}

test("a burned amount is shown with its asset code", () => {
  expect(textOf(burnOf("USDC:ISSUER"))).toContain("1 USDC");
});

test("a token cannot reorder the page through its asset code", () => {
  const text = textOf(burnOf("US\u202EDC:ISSUER"));
  expect(text).toContain("1 US\uFFFDDC");
  expect(text).not.toContain("\u202E");
});
