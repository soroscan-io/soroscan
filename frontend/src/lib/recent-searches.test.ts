import { beforeEach, expect, test, vi } from "vitest";
import { loadRecents, saveRecent } from "./recent-searches";

const KEY = "soroscan.recent-searches";
const ledger = (value: string) => ({ type: "ledger" as const, value });
const values = () => loadRecents().map(({ value }) => value);

beforeEach(() => {
  localStorage.clear();
});

test("the last places come first, each of them once, and only a few", () => {
  ["1", "2", "3", "4", "5", "6"].map(ledger).forEach(saveRecent);
  expect(values()).toEqual(["6", "5", "4", "3", "2"]);
  saveRecent(ledger("4"));
  expect(values()).toEqual(["4", "6", "5", "3", "2"]);
});

test("a project is kept as one, also beside a ledger of the same name", () => {
  const project = { type: "project" as const, value: "42" };
  saveRecent(project);
  saveRecent(ledger("42"));
  saveRecent(project);
  expect(loadRecents()).toEqual([project, ledger("42")]);
});

test("a transaction is kept by its place in a ledger too", () => {
  const place = { type: "tx" as const, value: "38115806-122" };
  saveRecent(place);
  expect(loadRecents()).toEqual([place]);
});

test("whatever else is in the storage leads nowhere", () => {
  const store = (kept: unknown) =>
    localStorage.setItem(KEY, JSON.stringify(kept));
  store([
    { type: "account", value: "javascript:alert(1)" },
    { type: "account", value: 7 },
    null,
    "text",
    { type: "tx", value: "12" },
    { type: "project", value: "../account" },
    { type: "project", value: 12 },
  ]);
  // the kind is read from the value, never taken from the storage
  expect(loadRecents()).toEqual([{ type: "ledger", value: "12" }]);
  store({ value: "12" });
  expect(loadRecents()).toEqual([]);
  localStorage.setItem(KEY, "{");
  expect(loadRecents()).toEqual([]);
});

test("without storage there are no recent places, and nothing breaks", () => {
  const refuse = () => {
    throw new Error("blocked");
  };
  const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
  saveRecent(ledger("1"));
  expect(loadRecents()).toEqual([]);
  get.mockRestore();
  set.mockRestore();
});
