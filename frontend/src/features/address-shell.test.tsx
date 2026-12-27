import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { KnownName, Labels, Tag } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { AddressShell } from "./address-shell";

const POOL = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const PROOF = "https://docs.blend.example";

const labelsWith = (known: Partial<KnownName>): Labels => ({
  names: new Map([
    [POOL, { name: "Blend pool", kind: "protocol", source: PROOF, ...known }],
  ]),
  reports: new Map(),
  projects: new Map([
    [
      "blend",
      {
        id: "blend",
        name: "Blend\u202E",
        kind: "defi",
        about: "People lend and borrow tokens here.",
        tokens: [],
        addresses: [POOL],
      },
    ],
  ]),
});

function show(known: Partial<KnownName>) {
  renderInApp(
    <AddressShell address={POOL} sort="contract" />,
    labelsWith(known),
  );
  const title = screen.getByRole("heading", { level: 1 });
  return {
    title: title.textContent,
    kind: title.nextElementSibling?.textContent,
    links: screen
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  };
}

test("an address leads to the project it belongs to, and to what proves that", () => {
  expect(show({ project: "blend" })).toEqual({
    title: "Blend pool",
    kind: "Protocol contract",
    links: [
      [POOL, `/contract/${POOL}`],
      // what somebody calls their project cannot turn the line around
      ["Blend\uFFFD", "/project/blend"],
      ["Proof", PROOF],
      ["Report", expect.stringContaining("template=report.yml")],
    ],
  });
});

test("the name of the project itself is said once, and leads there", () => {
  const { title, links } = show({ project: "blend", name: "Blend\u202E" });
  expect(title).toBe("Blend\uFFFD");
  expect(links.map(([words]) => words)).toEqual([
    "Blend\uFFFD",
    POOL,
    "Proof",
    "Report",
  ]);
  expect(links[0][1]).toBe("/project/blend");
});

test("a name without a project leads to its proof alone", () => {
  expect(show({}).links.map(([words]) => words)).toEqual([
    POOL,
    "Proof",
    "Report",
  ]);
});

test("an address that was replaced says so, and what it was", () => {
  expect(show({ tags: ["pool", "old"] }).kind).toBe(
    "Pool contract, replaced by a newer one",
  );
});

test("a warning of its own project stands instead of the newer one", () => {
  expect(show({ tags: ["pool", "old", "do-not-use"] }).kind).toBe(
    "Pool contract",
  );
  expect(
    screen.getByText(/^Do not use this contract\. Its own project warns/),
  ).toBeDefined();
});

test.each<[Tag, number]>([
  ["pool", 0],
  ["memo-required", 1],
])("an address tagged %s asks for a memo %i times", (tag, times) => {
  show({ tags: [tag] });
  expect(
    screen.queryAllByText(/^Payments to this address need a memo\./),
  ).toHaveLength(times);
});
