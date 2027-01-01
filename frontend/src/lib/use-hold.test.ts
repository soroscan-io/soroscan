import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useHold } from "./use-hold";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const held = (isWaiting: boolean) =>
  renderHook(useHold, { initialProps: isWaiting });

test("holds what is there for three seconds, and not again", () => {
  const { result, rerender } = held(true);
  expect(result.current).toBe(true);
  act(() => vi.advanceTimersByTime(2900));
  expect(result.current).toBe(true);
  act(() => vi.advanceTimersByTime(100));
  expect(result.current).toBe(false);
  rerender(false);
  rerender(true);
  expect(result.current).toBe(false);
});

test("lets go at once when the answer is there, and for good", () => {
  const { result, rerender } = held(true);
  rerender(false);
  expect(result.current).toBe(false);
  rerender(true);
  expect(result.current).toBe(false);
});

test("never holds what had nothing to wait for", () => {
  const { result, rerender } = held(false);
  expect(result.current).toBe(false);
  rerender(true);
  expect(result.current).toBe(false);
});
