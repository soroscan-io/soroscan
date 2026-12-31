import { act } from "@testing-library/react";
import { useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useChoices } from "@/features/post-quantum/use-choices";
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

test("a kind stays when the pause after typing ends right then", () => {
  const page = openAt("/");
  act(() => page.choices().type("safe"));
  act(() => {
    page.choices().pick(["ml_dsa_44"]);
    vi.advanceTimersByTime(200); // before the page was drawn with the kind
  });
  act(() => vi.advanceTimersByTime(1000));
  expect(page.address()).toBe("?q=safe&kind=ml_dsa_44");
});
