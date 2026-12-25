import { afterEach, expect, test, vi } from "vitest";
import { askAi } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function viewFor(view: unknown) {
  vi.stubGlobal("fetch", async () => Response.json({ summary: "ok", view }));
  return (await askAi("question", "mainnet", null, [])).view;
}

test("a view of a known entity is kept", async () => {
  const view = { kind: "contract", id: "C123", tab: "invocations" };
  expect(await viewFor(view)).toEqual(view);
});

test.each(["/evil.example", "home", "", 5])(
  "a view of kind %j is dropped",
  async (kind) => {
    expect(await viewFor({ kind, id: "x", tab: "y" })).toBeUndefined();
  },
);
