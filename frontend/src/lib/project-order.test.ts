import { expect, test } from "vitest";
import type { CountedContract } from "@/lib/indexer/client";
import type { Project } from "@/lib/labels";
import {
  entriesOf,
  inOrder,
  kept,
  newOf,
  risingOf,
  similarTo,
  sinceWhen,
  type Filter,
  type ProjectEntry,
} from "./project-order";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const DAY = 24 * 60 * 60_000;

/** A project with a contract of its own, and how much that one is used. */
function counted(
  name: string,
  use: Partial<CountedContract> = {},
  rest: Partial<Project> = {},
): [Project, CountedContract] {
  const contract = `C${name}`;
  return [
    {
      id: name.toLowerCase(),
      name,
      kind: "defi",
      about: "It does something.",
      tokens: [],
      addresses: [contract],
      ...rest,
    },
    { contract, calls: 0, callsBefore: 0, steps: [], ...use },
  ];
}

function listOf(...all: [Project, CountedContract][]): ProjectEntry[] {
  return entriesOf(
    all.map(([project]) => project),
    new Map(all.map(([, use]) => [use.contract, use])),
  );
}

const namesOf = (entries: ProjectEntry[]) => entries.map(({ name }) => name);

test("a project is listed with the use of all its contracts", () => {
  const [pool, use] = counted("Pool", { calls: 5 });
  const project = { ...pool, addresses: ["GISSUER", "CPool", "COther"] };
  const counts = new Map([
    ["CPool", use],
    ["COther", { ...use, contract: "COther", calls: 2 }],
  ]);
  const [entry] = entriesOf([project], counts);
  expect(entry).toMatchObject({ name: "Pool", contracts: 2, calls: 7 });
  // not counted yet, or nothing to count
  expect(entriesOf([project])[0]).toMatchObject({ use: undefined });
  expect(
    entriesOf([{ ...project, addresses: ["GISSUER"] }], counts)[0],
  ).toMatchObject({ contracts: 0, use: undefined, calls: undefined });
});

test("a list is kept to those that meet all filters", () => {
  const entries = listOf(
    counted("Called", { calls: 1 }),
    counted("Token", {}, { tokens: [{ code: "AQUA", issuer: "GISSUER" }] }),
    counted(
      "Both",
      { calls: 3 },
      { tokens: [{ code: "BLND", issuer: "GISSUER" }] },
    ),
    counted("Open", {}, { sourceCode: "https://github.com/open" }),
  );
  const left = (...filters: Filter[]) => namesOf(kept(entries, filters));
  expect(left()).toEqual(["Called", "Token", "Both", "Open"]);
  expect(left("called")).toEqual(["Called", "Both"]);
  expect(left("token")).toEqual(["Token", "Both"]);
  expect(left("open-source")).toEqual(["Open"]);
  expect(left("called", "token")).toEqual(["Both"]);
  expect(left("called", "token", "open-source")).toEqual([]);
});

const ENTRIES = listOf(
  counted("Kraken"),
  counted("doubled", {
    calls: 200,
    callsBefore: 100,
    inUseSince: "2024-05-01T00:00:00Z",
  }),
  counted("Steady", {
    calls: 5000,
    callsBefore: 5000,
    inUseSince: "2024-03-01T00:00:00Z",
  }),
  // five times as many, but of hardly any
  counted("Tiny", {
    calls: 50,
    callsBefore: 10,
    inUseSince: "2026-12-01T00:00:00Z",
  }),
  counted("Fallen", {
    calls: 100,
    callsBefore: 1000,
    inUseSince: "2025-01-01T00:00:00Z",
  }),
  counted("Agama"),
);

test("a list can be put in order by each of its sides", () => {
  expect(namesOf(inOrder(ENTRIES, "used"))).toEqual([
    "Steady",
    "doubled",
    "Fallen",
    "Tiny",
    "Agama",
    "Kraken",
  ]);
  expect(namesOf(inOrder(ENTRIES, "name"))).toEqual([
    "Agama",
    "doubled",
    "Fallen",
    "Kraken",
    "Steady",
    "Tiny",
  ]);
  expect(namesOf(inOrder(ENTRIES, "newest"))).toEqual([
    "Tiny",
    "Fallen",
    "doubled",
    "Steady",
    "Agama",
    "Kraken",
  ]);
});

test("those with nothing to see go last, and by name among their like", () => {
  const entries = listOf(
    counted("Closed", {}, { addresses: ["CClosed"], isGone: true }),
    counted("Closed but called", { calls: 3 }, { isGone: true }),
    counted("Unknown", {}, { addresses: [] }),
    counted("Empty", {}, { addresses: [] }),
    counted("Quiet"),
  );
  const expected = ["Closed but called", "Quiet", "Empty", "Unknown", "Closed"];
  expect(namesOf(inOrder(entries, "used"))).toEqual(expected);
  const [other] = counted("Other");
  expect(namesOf(similarTo(other, entries))).toEqual(expected);
  // whoever wants the names in order gets them so
  expect(namesOf(inOrder(entries, "name")).at(0)).toBe("Closed");
});

test("a list can be kept to those that the community paid for", () => {
  const award = (program: string) => ({
    funding: [{ program, round: "#1", source: "https://fund.example" }],
  });
  const entries = listOf(
    counted("Paid", {}, award("scf-build")),
    counted("Paid by others", {}, award("somebody-else")),
    counted("Unpaid"),
  );
  expect(namesOf(kept(entries, ["funded"]))).toEqual(["Paid"]);
});

test("a change counts only between two weeks with enough calls", () => {
  expect(namesOf(inOrder(ENTRIES, "rising"))).toEqual([
    "doubled",
    "Steady",
    "Fallen",
    // nobody can tell for these
    "Tiny",
    "Agama",
    "Kraken",
  ]);
  expect(namesOf(risingOf(ENTRIES))).toEqual(["doubled"]);
});

test("a week that was not counted is no rise", () => {
  const entries = listOf(
    counted("Pool", { calls: 900, callsBefore: undefined }),
  );
  expect(risingOf(entries)).toEqual([]);
});

test("what fits best goes first, and the most used of what fits alike", () => {
  const misfits = new Map([
    ["kraken", 0],
    ["tiny", 2],
    ["steady", 2],
  ]);
  const found = ENTRIES.filter(({ project }) => misfits.has(project.id));
  const misfit = (id: string) => misfits.get(id)!;
  expect(namesOf(inOrder(found, "best", misfit))).toEqual([
    "Kraken",
    "Steady",
    "Tiny",
  ]);
});

test("a project is new for 90 days after its first call", () => {
  const since = (days: number) => ({
    calls: days,
    inUseSince: new Date(NOW - days * DAY).toISOString(),
  });
  const entries = listOf(
    counted("Quiet", { ...since(3), calls: 0 }),
    counted("Young", since(5)),
    counted("Known", since(89)),
    counted("Old", since(91)),
    counted("Never"),
  );
  expect(namesOf(newOf(entries, NOW))).toEqual(["Known", "Young"]);
});

test("the beginning is told to the day as long as it is not long ago", () => {
  const told = (inUseSince?: string) => {
    const [{ use }] = listOf(counted("Pool", { inUseSince }));
    return sinceWhen(use!, NOW);
  };
  expect(told("2026-12-21T12:00:00Z")).toBe("since Dec 21");
  expect(told("2024-02-20T12:00:00Z")).toBe("since Feb 2024");
  expect(told()).toBeUndefined();
});

test("the others of a group are those of the same kind first", () => {
  const ofKind = (name: string, kind: string, calls = 0) =>
    counted(name, { calls }, { kind });
  const [wallet] = ofKind("Lobstr", "wallet");
  const entries = listOf(
    ofKind("Lobstr", "wallet"),
    ofKind("Kraken", "exchange", 90),
    ofKind("Blend", "defi", 800),
    ofKind("Nido", "wallet", 7),
    ofKind("Scopuly", "wallet", 70),
    ofKind("Wirex", "payments", 40),
  );
  expect(namesOf(similarTo(wallet, entries))).toEqual([
    "Scopuly",
    "Nido",
    "Kraken",
    "Wirex",
  ]);
});
