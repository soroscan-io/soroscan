import type { ComponentProps } from "react";
import { expect, test } from "vitest";
import type { KnownName, Mark } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { WarningNotice } from "./address-label";

type Subject = ComponentProps<typeof WarningNotice>["subject"];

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
