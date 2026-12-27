import type { ComponentProps } from "react";
import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { KnownName, Labels, Mark } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { AddressLabel, WarningNotice } from "./address-label";

type Subject = ComponentProps<typeof WarningNotice>["subject"];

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

test("a warning of its own project stands instead of the newer one", () => {
  const labels = labelsWith({ tags: ["pool", "old", "do-not-use"] });
  const { container } = renderInApp(<AddressLabel address={POOL} />, labels);
  expect(container.textContent).toBe("Pool contractProofReport");
});

test("why to stay away from an address, and where that is proven", () => {
  const source = "https://github.com/soroscan-io/address-labels/issues/7";
  const given: KnownName = {
    name: "Blend pool",
    kind: "protocol",
    source: "https://docs.blend.example/attack",
    tags: ["pool", "do-not-use"],
  };
  const notice = (subject: Subject, mark: Mark) => {
    const { container, unmount } = renderInApp(
      <WarningNotice mark={mark} subject={subject} />,
    );
    const link = container.querySelector("a");
    const said = [container.textContent, link?.getAttribute("href")];
    unmount();
    return said;
  };

  for (const subject of ["address", "contract", "account", "token"] as const) {
    expect(notice(subject, { known: given })).toEqual([
      `Do not use this ${subject}. Its own project warns about it. See the proof`,
      given.source,
    ]);
  }
  expect(notice("contract", { known: { ...given, tags: ["pool"] } })).toEqual([
    "",
    undefined,
  ]);
  expect(notice("contract", {})).toEqual(["", undefined]);

  // what others found out about it weighs more
  const report = { note: "Takes everything\u202E.", source };
  expect(notice("contract", { known: given, report })).toEqual([
    "This address was reported: Takes everything\uFFFD. Read the report",
    source,
  ]);
  expect(notice("token", { report })[0]).toContain(
    "The issuer of this token was reported: ",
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
