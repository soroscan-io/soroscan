import { expect, test } from "vitest";
import type { Project } from "@/lib/labels";
import { inOrder, type ProjectEntry } from "@/lib/project-order";
import { resultsFor, withoutWorth } from "@/lib/project-results";
import { searchIn } from "@/lib/project-search";
import { withWorth } from "./project-worth";

function entry(name: string, addresses: string[], calls = 0): ProjectEntry {
  const project: Project = {
    id: name,
    name,
    kind: "defi",
    about: "",
    tokens: [],
    addresses,
  };
  return { project, name, contracts: addresses.length, calls };
}
const part = (contract: string, usd: bigint, inside?: string) => ({
  contract,
  asset: "XLM",
  amount: 1n,
  usd,
  inside,
});

const VALUE = {
  at: "2026-12-31T10:00:00Z",
  parts: [
    part("CA", 5n),
    part("CB", 7n),
    part("CB", 2n, "CA"),
    part("CLARGE", 2n ** 80n),
    part("CEMPTY", 0n),
  ],
  unpriced: [],
};
const ENTRIES = [
  entry("Busy", ["CX"], 90),
  entry("Pair", ["CA", "CB"], 1),
  entry("Empty", ["CEMPTY"], 5),
  entry("Large", ["CLARGE"]),
];

test("a project is worth what its contracts keep, counted once", () => {
  expect(withWorth(ENTRIES, VALUE)?.map(({ worth }) => worth)).toEqual([
    undefined,
    12n,
    undefined,
    2n ** 80n,
  ]);
  expect(withWorth(undefined, VALUE)).toBeUndefined();
});

test("what is not on the list counts for the project that names it", () => {
  const brought = { ...part("CNEW", 7n), of: "CX", name: "Pair" };
  const all = { ...VALUE, parts: [...VALUE.parts, brought] };
  expect(withWorth(ENTRIES, all)?.map(({ worth }) => worth)).toEqual([
    7n,
    12n,
    undefined,
    2n ** 80n,
  ]);
});

test("those that keep the most go first, and the most called of the others", () => {
  const entries = withWorth(ENTRIES, VALUE)!;
  expect(inOrder(entries, "value").map(({ name }) => name)).toEqual([
    "Large",
    "Pair",
    "Busy",
    "Empty",
  ]);
});

test("without any value the most used go first", () => {
  const choices = withoutWorth({
    text: "",
    sort: "value",
    filters: [],
    view: "tiles",
  });
  expect(choices.sort).toBe("used");
  expect(withoutWorth({ ...choices, sort: "name" }).sort).toBe("name");
  const search = searchIn([], new Map());
  expect(resultsFor(choices, ENTRIES, search).entries[0].name).toBe("Busy");
});
