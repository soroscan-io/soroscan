import { beforeEach, expect, test, vi } from "vitest";
import {
  inWords,
  isOpenMinded,
  keptText,
  loadView,
  readChoices,
  saveView,
  sortOf,
  writeChoices,
  type Choices,
} from "./project-choices";

const NOTHING: Choices = { text: "", filters: [], view: "tiles" };
const CONTRACT = "CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

const read = (search: string, view: Choices["view"] = "tiles") =>
  readChoices(new URLSearchParams(search), view);
const write = (choices: Partial<Choices>, search = "") =>
  writeChoices(new URLSearchParams(search), {
    ...NOTHING,
    ...choices,
  }).toString();

beforeEach(() => {
  localStorage.clear();
});

test.each<[string, Partial<Choices>]>([
  ["", {}],
  ["q=lend", { text: "lend" }],
  ["q=sushi+swap&sort=name", { text: "sushi swap", sort: "name" }],
  ["q=lend&sort=used", { text: "lend", sort: "used" }],
  ["sort=rising", { sort: "rising" }],
  ["only=called&only=open-source", { filters: ["called", "open-source"] }],
  ["view=list", { view: "list" }],
  [
    "q=lend&sort=newest&only=token&view=list",
    { text: "lend", sort: "newest", filters: ["token"], view: "list" },
  ],
])(
  "the address ?%s holds what was chosen, and gives it back",
  (search, all) => {
    expect(write(all)).toBe(search);
    expect(read(search)).toEqual({ ...NOTHING, ...all });
  },
);

test("what is not about these choices stays in the address", () => {
  expect(
    write({ text: "lend" }, "tab=defi&network=testnet&q=swap&sort=name"),
  ).toBe("tab=defi&network=testnet&q=lend");
});

test("the usual order is left out of the address", () => {
  expect(write({ sort: "used" })).toBe("");
  expect(write({ text: "lend", sort: "best" })).toBe("q=lend");
  // left over from a text that is gone
  expect(write({ sort: "best" })).toBe("");
});

test("whatever is mistyped in an address counts as not chosen", () => {
  expect(read("sort=toString&only=all&view=map&q=")).toEqual(NOTHING);
  expect(read("only=token&only=called&only=token").filters).toEqual([
    "called",
    "token",
  ]);
  expect(read(`q=${"a".repeat(500)}`).text).toHaveLength(200);
});

test("the last view counts where the address names none", () => {
  expect(read("", "list").view).toBe("list");
  expect(read("view=tiles", "list").view).toBe("tiles");
  expect(read("view=map", "list").view).toBe("list");
});

test("a search puts the best match first, unless another order was chosen", () => {
  expect(sortOf({ text: "" })).toBe("used");
  expect(sortOf({ text: "lend" })).toBe("best");
  expect(sortOf({ text: "lend", sort: "name" })).toBe("name");
  expect(sortOf({ text: "  ", sort: "best" })).toBe("used");
});

test("the order and the filters are said in words", () => {
  const words = (choices: Partial<Choices>) =>
    inWords({ ...NOTHING, ...choices });
  expect(words({})).toBe("The most used first.");
  expect(words({ text: "lend" })).toBe("The best match first.");
  expect(words({ sort: "name", filters: ["token"] })).toBe(
    "From A to Z. Only those with a token.",
  );
  expect(
    words({ sort: "rising", filters: ["called", "token", "open-source"] }),
  ).toBe(
    "The largest growth first. Only those called this week, with a token, and with open source code.",
  );
});

test("whoever chose nothing yet can be shown some of everything", () => {
  expect(isOpenMinded(NOTHING)).toBe(true);
  expect(isOpenMinded({ ...NOTHING, text: " ", sort: "used" })).toBe(true);
  expect(isOpenMinded({ ...NOTHING, text: "a" })).toBe(false);
  expect(isOpenMinded({ ...NOTHING, sort: "name" })).toBe(false);
  expect(isOpenMinded({ ...NOTHING, filters: ["token"] })).toBe(false);
});

test.each([
  ["a few words", "how to earn interest on euros", true],
  ["a contract", CONTRACT, true],
  ["a token with its issuer", `USDC-${ISSUER}`, true],
  // a secret key with a mistake in it is as long as these
  ["a contract with a letter missing", CONTRACT.slice(1), false],
  ["one beside a word", `my ${CONTRACT}`, false],
  [
    "the beginning of a recovery phrase",
    "legal winner thank year wave sausage worth",
    false,
  ],
])("%s is kept in the address: %s", (_, text, isKept) => {
  expect(keptText(text)).toBe(isKept ? text : "");
  expect(write({ text, view: "list" })).toBe(
    isKept
      ? new URLSearchParams({ q: text, view: "list" }).toString()
      : "view=list",
  );
});

test("the last view is remembered", () => {
  expect(loadView()).toBe("tiles");
  saveView("list");
  expect(loadView()).toBe("list");
  localStorage.setItem("soroscan.projects-view", "map");
  expect(loadView()).toBe("tiles");
});

test("a browser without storage shows the usual view", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  expect(() => saveView("list")).not.toThrow();
  expect(loadView()).toBe("tiles");
  vi.restoreAllMocks();
});
