import { beforeEach, expect, test, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { DataCell, DataRow, DataTable } from "@/components/data-table";
import { ShowRest } from "@/components/show-more";
import { renderInApp } from "@/test-app";
import { useShortList } from "./use-short-list";

const LETTERS = [..."abcdefgh"];

function Letters({ count, atOnce }: { count: number; atOnce?: number }) {
  const list = useShortList("letters", { total: count, atFirst: 3, atOnce });
  return (
    <>
      <DataTable columns={[{ label: "Letter" }]}>
        {LETTERS.slice(0, list.shown).map((letter, index) => (
          <DataRow key={letter} ref={list.refOf(index)}>
            <DataCell>{letter}</DataCell>
          </DataRow>
        ))}
      </DataTable>
      <ShowRest list={list} />
    </>
  );
}

const shown = () =>
  screen
    .getAllByRole("cell")
    .map(({ textContent }) => textContent)
    .join("");
const button = () => screen.queryByRole("button");
const press = () => fireEvent.click(button()!);

beforeEach(() => {
  window.history.replaceState(null, "");
  // jsdom lays nothing out, so there is nowhere to scroll to
  Element.prototype.scrollIntoView = vi.fn();
});

test("the rest comes at once, and the keyboard goes to where it begins", () => {
  renderInApp(<Letters count={8} />);
  expect(shown()).toBe("abc");
  expect(button()?.textContent).toBe("Show 5 more");
  press();
  expect(shown()).toBe("abcdefgh");
  expect(document.activeElement?.textContent).toBe("d");

  expect(button()?.textContent).toBe("Show fewer");
  press();
  expect(shown()).toBe("abc");
  // the button is where the list ends now
  expect(vi.mocked(Element.prototype.scrollIntoView)).toHaveBeenCalledOnce();
  // no row can be reached by the keyboard before there is a reason for it
  expect(document.querySelector("tr[tabindex]")).toBeNull();
});

test("a rest that would be too much comes step by step", () => {
  renderInApp(<Letters count={8} atOnce={2} />);
  for (const [text, rows, first] of [
    ["Show 2 more of 8", "abcde", "d"],
    ["Show 2 more of 8", "abcdefg", "f"],
    ["Show 1 more", "abcdefgh", "h"],
  ]) {
    expect(button()?.textContent).toBe(text);
    press();
    expect(shown()).toBe(rows);
    expect(document.activeElement?.textContent).toBe(first);
  }
  press();
  expect(shown()).toBe("abc");
});

test("a list that is short anyway has nothing to press", () => {
  const { unmount } = renderInApp(<Letters count={3} />);
  expect(shown()).toBe("abc");
  expect(button()).toBeNull();
  unmount();

  // it was opened when it had more
  window.history.replaceState({ opened: { letters: 1 } }, "");
  renderInApp(<Letters count={2} />);
  expect(shown()).toBe("ab");
  expect(button()).toBeNull();
});
