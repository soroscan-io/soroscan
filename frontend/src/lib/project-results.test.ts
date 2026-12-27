import { expect, test } from "vitest";
import type { Project } from "@/lib/labels";
import type { Choices } from "@/lib/project-choices";
import type { ProjectEntry } from "@/lib/project-order";
import { resultsFor, withoutCounts } from "./project-results";
import { searchIn } from "./project-search";

function entry(
  name: string,
  about: string,
  calls: number,
  rest: Partial<Project> = {},
): ProjectEntry {
  const id = name.toLowerCase();
  const project = {
    id,
    name,
    kind: "defi",
    about,
    tokens: [],
    addresses: [],
    ...rest,
  };
  return { project, name, contracts: 1, calls };
}

const ENTRIES = [
  entry("Lendly", "Swap one token for another.", 5),
  entry("Pond", "Lend and borrow tokens.", 90, {
    sourceCode: "https://github.com/pond",
  }),
  entry("Vault", "Deposit a token and earn interest.", 40),
];
const SEARCH = searchIn(
  ENTRIES.map(({ project }) => project),
  new Map(),
);

const NOTHING: Choices = { text: "", filters: [], view: "tiles" };

function shownFor(change: Partial<Choices>) {
  const { entries, corrected } = resultsFor(
    { ...NOTHING, ...change },
    ENTRIES,
    SEARCH,
  );
  return { names: entries.map(({ name }) => name), corrected };
}

test("without a text all are there, the most used first", () => {
  expect(shownFor({})).toEqual({ names: ["Pond", "Vault", "Lendly"] });
  expect(shownFor({ sort: "name" }).names).toEqual(["Lendly", "Pond", "Vault"]);
  expect(shownFor({ filters: ["open-source"] }).names).toEqual(["Pond"]);
  expect(resultsFor(NOTHING, ENTRIES, SEARCH).findings).toBeUndefined();
});

test("a text puts those that fit best first, unless another order is chosen", () => {
  expect(shownFor({ text: "lend" }).names).toEqual(["Lendly", "Pond"]);
  expect(shownFor({ text: "lend", sort: "used" }).names).toEqual([
    "Pond",
    "Lendly",
  ]);
  expect(shownFor({ text: "lend", filters: ["open-source"] }).names).toEqual([
    "Pond",
  ]);
});

test("a slip is corrected only where nothing fits as it is", () => {
  expect(shownFor({ text: "intrest" })).toEqual({
    names: ["Vault"],
    corrected: "interest",
  });
  // the other word alone would leave all of them
  expect(shownFor({ text: "token intrest" })).toEqual({
    names: ["Vault"],
    corrected: "token interest",
  });
  expect(shownFor({ text: "lend" }).corrected).toBeUndefined();
  expect(shownFor({ text: "zebra" })).toEqual({ names: [] });
});

test("a filter that leaves nothing is no slip", () => {
  expect(shownFor({ text: "swap", filters: ["open-source"] })).toEqual({
    names: [],
  });
});

test("without the calls whatever needs them gives way", () => {
  const change = (choices: Partial<Choices>) =>
    withoutCounts({ ...NOTHING, ...choices });
  expect(change({}).sort).toBe("name");
  expect(change({ sort: "rising" }).sort).toBe("name");
  expect(change({ filters: ["called", "token"] }).filters).toEqual(["token"]);
  // how well a text fits is known all the same
  expect(change({ text: "lend" }).sort).toBeUndefined();
});
