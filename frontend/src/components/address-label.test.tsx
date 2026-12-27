import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { KnownName, Labels } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { AddressLabel } from "./address-label";

const POOL = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const labelsWith = (known: Partial<KnownName>): Labels => ({
  names: new Map([
    [
      POOL,
      {
        name: "Blend pool",
        kind: "protocol",
        source: "https://docs.blend.example",
        ...known,
      },
    ],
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

const links = () =>
  screen
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);

test("an address leads to the project it belongs to", () => {
  const { container } = renderInApp(
    <AddressLabel address={POOL} />,
    labelsWith({ project: "blend" }),
  );
  expect(container.textContent).toContain("Protocol contractProof");
  // what somebody calls their project cannot turn the line around
  expect(links()[0]).toEqual(["Blend\uFFFD", "/project/blend"]);
});

test("an address that was replaced says so, and what it was", () => {
  const { container } = renderInApp(
    <AddressLabel address={POOL} />,
    labelsWith({ project: "blend", tags: ["pool", "old"] }),
  );
  expect(container.textContent).toMatch(
    /^Blend.Pool contractProofReportThe project has a newer one now\.$/,
  );
});

test("a name without a project leads to its proof alone", () => {
  const { container } = renderInApp(
    <AddressLabel address={POOL} />,
    labelsWith({}),
  );
  expect(container.textContent).toBe("Protocol contractProofReport");
  expect(links()[0]).toEqual(["Proof", "https://docs.blend.example"]);
});
