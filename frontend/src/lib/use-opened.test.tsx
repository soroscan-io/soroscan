import { expect, test } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { Link } from "react-router";
import { renderInApp } from "@/test-app";
import { useOpened } from "./use-opened";

function List({ name }: { name: string }) {
  const [times, setTimes] = useOpened(name);
  return (
    <button onClick={() => setTimes(times === 2 ? 0 : times + 1)}>
      {`${name} ${times}`}
    </button>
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

test("a list is as far open as whoever comes back left it", () => {
  window.history.replaceState({ key: "first" }, "");
  const { unmount } = renderInApp(lists);
  expect(shown()).toEqual(["old 0", "new 0"]);
  fireEvent.click(screen.getByText("new 0"));
  fireEvent.click(screen.getByText("new 1"));
  unmount();

  const later = renderInApp(lists);
  expect(shown()).toEqual(["old 0", "new 2"]);
  // what else is kept there belongs to the router
  expect(window.history.state.key).toBe("first");
  later.unmount();

  window.history.pushState(null, "");
  renderInApp(lists);
  expect(shown()).toEqual(["old 0", "new 0"]);
});

test("a step within the page takes the open lists along", () => {
  window.history.replaceState(null, "");
  renderInApp(lists);
  fireEvent.click(screen.getByText("old 0"));

  // the router puts an entry of its own there
  window.history.replaceState({ key: "second" }, "");
  fireEvent.click(screen.getByText("7 days"));
  expect(shown()).toEqual(["old 1", "new 0"]);
  expect(window.history.state).toEqual({ key: "second", opened: { old: 1 } });
});

test("each list is kept for itself, and a closed one is closed", () => {
  window.history.replaceState(null, "");
  const { unmount } = renderInApp(lists);
  fireEvent.click(screen.getByText("old 0"));
  fireEvent.click(screen.getByText("old 1"));
  fireEvent.click(screen.getByText("new 0"));
  unmount();

  const later = renderInApp(lists);
  expect(shown()).toEqual(["old 2", "new 1"]);
  fireEvent.click(screen.getByText("old 2"));
  later.unmount();

  renderInApp(lists);
  expect(shown()).toEqual(["old 0", "new 1"]);
});
