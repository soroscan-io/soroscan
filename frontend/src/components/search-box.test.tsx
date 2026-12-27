import { cleanup, fireEvent, screen } from "@testing-library/react";
import { useLocation } from "react-router";
import { beforeEach, expect, test } from "vitest";
import type { Labels } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { SearchBox } from "./search-box";

const EXCHANGE = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
// made of one repeated byte, so it never belonged to anybody
const SECRET = "SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X";

const LABELS: Labels = {
  names: new Map([
    [
      EXCHANGE,
      { name: "Kraken", kind: "exchange", source: "https://example.com" },
    ],
  ]),
  reports: new Map(),
  projects: new Map([
    [
      "sea-monsters",
      {
        id: "sea-monsters",
        name: "Sea Monsters",
        kind: "game",
        about: "People raise animals of the deep sea here.",
        tokens: [],
        addresses: [EXCHANGE],
      },
    ],
  ]),
};

function Place() {
  return <output>{useLocation().pathname}</output>;
}

function open(start?: string, labels = LABELS) {
  renderInApp(
    <>
      <SearchBox start={start} />
      <Place />
    </>,
    labels,
  );
  const field = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search",
  });
  fireEvent.focus(field);
  return field;
}

const type = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });
const place = () => document.querySelector("output")?.textContent;

beforeEach(() => {
  localStorage.clear();
  // jsdom lays nothing out, so there is nowhere to scroll to
  Element.prototype.scrollIntoView = () => {};
});

test("a known name leads to its address", () => {
  const field = open();
  type(field, "krak");
  expect(screen.getAllByRole("option")[0].textContent).toContain("Kraken");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(place()).toBe(`/account/${EXCHANGE}`);
});

test("a project leads to its page, and is offered again as long as it is listed", () => {
  const field = open();
  type(field, "sea mon");
  expect(screen.getByRole("option").textContent).toBe("Sea MonstersProject");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(place()).toBe("/project/sea-monsters");
  fireEvent.focus(field);
  expect(screen.getByRole("option").textContent).toBe("Sea MonstersProject");
  cleanup();

  open(undefined, { ...LABELS, projects: undefined });
  expect(screen.queryByRole("option")).toBeNull();
});

test("the last places are offered before anything is typed", () => {
  const field = open();
  expect(screen.queryByRole("option")).toBeNull();
  type(field, "66,198,700");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(place()).toBe("/ledger/66198700");
  fireEvent.focus(field);
  expect(screen.getByRole("option").textContent).toBe("66,198,700Ledger");
});

test("the list says whether it is there, and comes back when it is wanted", () => {
  const field = open();
  const isOpen = () => {
    const isListed = screen.queryByRole("option") !== null;
    expect(field.getAttribute("aria-expanded")).toBe(String(isListed));
    return isListed;
  };
  expect(isOpen()).toBe(false);
  type(field, "66198700");
  expect(isOpen()).toBe(true);
  for (const key of ["ArrowDown", "Enter"]) {
    fireEvent.keyDown(field, { key: "Escape" });
    expect(isOpen()).toBe(false);
    fireEvent.keyDown(field, { key });
    expect(isOpen()).toBe(true);
  }
  fireEvent.keyDown(field, { key: "Enter" });
  expect(place()).toBe("/ledger/66198700");
});

test("the keys that move the caret still move it", () => {
  const field = open("66198700");
  // false would mean that somebody took the key
  expect(fireEvent.keyDown(field, { key: "Home" })).toBe(true);
  expect(fireEvent.keyDown(field, { key: "End" })).toBe(true);
  expect(fireEvent.keyDown(field, { key: "ArrowDown" })).toBe(false);
});

test("a secret key leaves the field at once and stays nowhere", () => {
  const field = open();
  type(field, SECRET);
  expect(field.value).toBe("");
  expect(screen.getByText("This is a secret key")).toBeDefined();
  expect(document.body.innerHTML).not.toContain(SECRET);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(place()).toBe("/");
  expect(localStorage.length).toBe(0);
  // the warning goes once something else is typed
  type(field, "5");
  expect(screen.queryByText("This is a secret key")).toBeNull();
});

test("an address that is nearly right says what is wrong with it", () => {
  const field = open(EXCHANGE.slice(0, -1));
  expect(field.value).toBe(EXCHANGE.slice(0, -1));
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.getByText(/have 56 characters, and it has 55/)).toBeDefined();
});
