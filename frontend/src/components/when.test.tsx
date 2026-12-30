import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Paused } from "@/lib/paused";
import { renderInApp } from "@/test-app";
import { When, WhenSwitch } from "./when";

const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
const AT = "2026-12-26T11:58:00Z";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

test("one switch turns every age into a time, and the choice is kept", () => {
  renderInApp(
    <>
      <WhenSwitch />
      <When at={AT} />
      <When at="2026-12-26T09:00:00Z" to="/tx/abc" />
    </>,
  );
  expect(screen.getByText("2m ago")).toBeDefined();
  expect(screen.getByRole("link", { name: "3h ago" })).toBeDefined();

  fireEvent.click(screen.getByRole("button", { name: "Age" }));
  expect(screen.queryByText("2m ago")).toBeNull();
  expect(screen.getAllByText(/Dec 26, 2026, \d{2}:\d{2}:\d{2}/)).toHaveLength(
    2,
  );
  expect(localStorage.length).toBe(1);

  fireEvent.click(screen.getByRole("button", { name: "Time" }));
  expect(screen.getByText("2m ago")).toBeDefined();
  expect(localStorage.length).toBe(0);
});

test("where room is scarce, an exact time leaves the rest to the tooltip", async () => {
  renderInApp(
    <>
      <WhenSwitch />
      <When at={AT} isShort />
    </>,
  );
  expect(screen.getByRole("time").textContent).toBe("2m ago");

  fireEvent.click(screen.getByRole("button", { name: "Age" }));
  expect(screen.getByRole("time").textContent).toBe("Dec 26, 11:58");
  fireEvent.focus(screen.getByRole("time"));
  expect(screen.getByRole("tooltip").textContent).toContain(
    "Dec 26, 2026, 11:58:00",
  );
  fireEvent.click(screen.getByRole("button", { name: "Time" }));
});

test("a short exact time names its year once that is no longer clear", () => {
  renderInApp(
    <>
      <WhenSwitch />
      <When at="2025-12-27T11:58:00Z" isShort />
      <When at="2024-02-21T19:51:10Z" isShort />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Age" }));
  expect(
    screen.getAllByRole("time").map(({ textContent }) => textContent),
  ).toEqual(["Dec 27, 11:58", "Feb 21, 2024"]);
  fireEvent.click(screen.getByRole("button", { name: "Time" }));
});

test("ages grow by themselves, but not on a page that is paused", () => {
  const { unmount } = renderInApp(<When at={AT} />);
  act(() => vi.advanceTimersByTime(61_000));
  expect(screen.getByRole("time").textContent).toBe("3m ago");
  unmount();

  vi.setSystemTime(NOW);
  renderInApp(
    <Paused value={true}>
      <When at={AT} />
    </Paused>,
  );
  act(() => vi.advanceTimersByTime(61_000));
  expect(screen.getByRole("time").textContent).toBe("2m ago");
});
