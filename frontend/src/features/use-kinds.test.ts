import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { OpFamily } from "@/lib/activity";
import type { PresentedEntry } from "@/lib/history";
import { FAILED, useKinds } from "./use-kinds";

function row(label: string, family: OpFamily, failed = false): PresentedEntry {
  return {
    entry: { hash: "a".repeat(64), lastToken: "1", operations: [] },
    op: { type: label, label, family },
    failed,
  };
}

const ROWS = [
  row("Payment", "transfer"),
  row("Swap", "dex", true),
  row("Swap", "dex", true),
  row("Swap", "dex"),
  row("Payment", "transfer", true),
  row("Create account", "transfer"),
  row("Contract call", "contract"),
];

test("counts each transaction once, the largest kind first and failures last", () => {
  const { result } = renderHook(() => useKinds(ROWS));
  const { kinds } = result.current;
  expect(kinds.map(({ name, count }) => [name, count])).toEqual([
    ["Payments", 2],
    ["Trades", 1],
    ["Contract calls", 1],
    [FAILED, 3],
  ]);
  expect(kinds.reduce((sum, { count }) => sum + count, 0)).toBe(ROWS.length);
});

test("tells the rows apart by another name when it is given one", () => {
  const nameOf = ({ op }: PresentedEntry) => op.label;
  const { result } = renderHook(() => useKinds(ROWS, { nameOf }));
  expect(result.current.kinds.map(({ name }) => name)).toEqual([
    "Payment",
    "Swap",
    "Create account",
    "Contract call",
    FAILED,
  ]);
});

test("a picked kind leaves only its own rows until it is let go", () => {
  const onPick = vi.fn();
  const { result } = renderHook(() => useKinds(ROWS, { onPick }));
  const shown = () => ROWS.filter(result.current.isPicked).length;
  expect(shown()).toBe(7);
  act(() => result.current.pick("Payments"));
  expect(shown()).toBe(2);
  act(() => result.current.pick(FAILED));
  expect(shown()).toBe(3);
  act(() => result.current.pick(FAILED));
  expect(shown()).toBe(7);
  expect(onPick).toHaveBeenCalledTimes(3);
});

test("a picked kind that the next list lacks hides nothing", () => {
  const { result, rerender } = renderHook(({ rows }) => useKinds(rows), {
    initialProps: { rows: ROWS },
  });
  act(() => result.current.pick("Trades"));
  const next = [row("Payment", "transfer"), row("Contract call", "contract")];
  rerender({ rows: next });
  expect(result.current.picked).toBeUndefined();
  expect(next.filter(result.current.isPicked)).toHaveLength(2);
  rerender({ rows: ROWS });
  expect(result.current.picked).toBe("Trades");
});
