import { act } from "@testing-library/react";
import { useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useChoices } from "@/features/projects/use-choices";
import { renderInApp } from "@/test-app";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function openAt(address: string) {
  let last: ReturnType<typeof useChoices>;
  let shown = "";
  function Page() {
    last = useChoices();
    shown = useLocation().search;
    return null;
  }
  renderInApp(<Page />, undefined, address);
  return { choices: () => last, address: () => shown };
}

test("what is typed reaches the address after a pause", () => {
  const page = openAt("/");
  act(() => page.choices().type("safe"));
  expect(page.address()).toBe("");
  act(() => vi.advanceTimersByTime(200));
  expect(page.address()).toBe("?q=safe");
});

test("a choice stays when the pause after typing ends right then", () => {
  for (const [choose, kept] of [
    [(page) => page.choose({ sort: "name" }), "?q=safe&sort=name"],
    [(page) => page.show("list"), "?q=safe&view=list"],
  ] satisfies [(page: ReturnType<typeof useChoices>) => void, string][]) {
    const page = openAt("/");
    act(() => page.choices().type("safe"));
    act(() => {
      choose(page.choices());
      vi.advanceTimersByTime(200); // before the page was drawn with it
    });
    act(() => vi.advanceTimersByTime(1000));
    expect(page.address()).toBe(kept);
  }
});
