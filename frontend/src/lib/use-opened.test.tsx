import { expect, test } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { Link } from "react-router";
import { renderInApp } from "@/test-app";
import { useOpened } from "./use-opened";

function List({ name }: { name: string }) {
  const [isOpen, setIsOpen] = useOpened(name);
  return (
    <button onClick={() => setIsOpen(!isOpen)}>{`${name} ${isOpen}`}</button>
  );
}

const lists = (
  <>
    <List name="old" />
    <List name="new" />
    <Link to="?tab=7d">7 days</Link>
  </>
);

const shown = () =>
  screen.getAllByRole("button").map(({ textContent }) => textContent);

test("a list that was opened is open for whoever comes back", () => {
  window.history.replaceState({ key: "first" }, "");
  const { unmount } = renderInApp(lists);
  expect(shown()).toEqual(["old false", "new false"]);
  fireEvent.click(screen.getByText("new false"));
  unmount();

  const later = renderInApp(lists);
  expect(shown()).toEqual(["old false", "new true"]);
  // what else is kept there belongs to the router
  expect(window.history.state.key).toBe("first");
  later.unmount();

  window.history.pushState(null, "");
  renderInApp(lists);
  expect(shown()).toEqual(["old false", "new false"]);
});

test("a step within the page takes the open lists along", () => {
  window.history.replaceState(null, "");
  renderInApp(lists);
  fireEvent.click(screen.getByText("old false"));

  // the router puts an entry of its own there
  window.history.replaceState({ key: "second" }, "");
  fireEvent.click(screen.getByText("7 days"));
  expect(shown()).toEqual(["old true", "new false"]);
  expect(window.history.state).toEqual({ key: "second", opened: ["old"] });
});

test("each list is kept for itself, and a closed one is closed", () => {
  window.history.replaceState(null, "");
  const { unmount } = renderInApp(lists);
  fireEvent.click(screen.getByText("old false"));
  fireEvent.click(screen.getByText("new false"));
  unmount();

  const later = renderInApp(lists);
  expect(shown()).toEqual(["old true", "new true"]);
  fireEvent.click(screen.getByText("old true"));
  later.unmount();

  renderInApp(lists);
  expect(shown()).toEqual(["old false", "new true"]);
});
