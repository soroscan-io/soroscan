import { afterEach, expect, test, vi } from "vitest";
import { askAi } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function answerTo(body: object) {
  vi.stubGlobal("fetch", async () => Response.json({ summary: "ok", ...body }));
  return askAi("question", "mainnet", null, []);
}

async function viewFor(view: unknown) {
  return (await answerTo({ view })).view;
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

test("an answer names what was looked up, except what has no page", async () => {
  const answer = await answerTo({
    entities: [
      { kind: "ledger", id: "5", network: "mainnet" },
      { kind: "network", id: "mainnet", network: "mainnet" },
      null,
    ],
  });
  expect(answer.about).toEqual([{ kind: "ledger", id: "5" }]);
  expect((await answerTo({})).about).toEqual([]);
});
