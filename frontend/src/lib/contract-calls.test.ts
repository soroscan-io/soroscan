import { expect, test } from "vitest";
import type { PrimaryOp } from "./activity";
import { byFunction } from "./contract-calls";
import type { PresentedEntry } from "./history";

function call(detail?: string): PresentedEntry {
  const op: PrimaryOp = {
    type: "invoke_host_function",
    label: "Contract call",
    family: "contract",
    detail,
  };
  return {
    entry: { hash: "a".repeat(64), lastToken: "1", operations: [] },
    op,
    failed: false,
  };
}

test("calls are told apart by their function, the most called ones in color", () => {
  const names = ["swap", "swap", "swap", "claim", "claim", "deposit", "stop"];
  const kinds = byFunction(names.map(call)).map(({ op }) => op);
  expect(kinds.map(({ label }) => label)).toEqual(names);
  expect(kinds.map(({ family }) => family)).toEqual([
    "contract",
    "contract",
    "contract",
    "transfer",
    "transfer",
    "dex",
    "other",
  ]);
});

test("a call whose function cannot be read keeps the name of its kind", () => {
  expect(byFunction([call()])[0].op.label).toBe("Contract call");
});
