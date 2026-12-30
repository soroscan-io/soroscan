import { expect, test } from "vitest";
import {
  codeChanges,
  endOf,
  gapAfter,
  knowsAllChanges,
  lastRenewal,
  lenderIn,
  makerOf,
  ownCodeOf,
  pathTo,
  sizesOf,
  untoldIn,
} from "./contract-history";
import type { LifeEvent, LifePage } from "@/lib/indexer/client";

const ACCOUNT = "GC6W52VIANBUNTGVW4AHRSIOZRUYBSHKVLSUJULMA6TUGU6TBMUOKICV";
const RELAYER = "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA";
const FACTORY = "CDWMA5P5CYR7JNUGTQVETOCSJZWSGNLEILF7JMBF3QIV5BKKVGDKKI4G";
const WALLET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const [FIRST, SECOND, THIRD] = ["1", "2", "3"].map((part) => part.repeat(64));

function event(
  what: LifeEvent["what"],
  ledger: number,
  parts: Partial<LifeEvent> = {},
): LifeEvent {
  return {
    what,
    ledger,
    closedAt: "2026-12-01T00:00:00Z",
    txHash: ledger.toString(16).padStart(64, "0"),
    source: ACCOUNT,
    ...parts,
  };
}

const MADE = event("created", 100, { code: FIRST, until: 500 });
const CHANGE = event("changed", 200, { code: SECOND });

/** What the index answers when it is asked for the changes of the code. */
function answer(parts: Partial<LifePage> = {}): LifePage {
  const { events = [] } = parts;
  return {
    events,
    made: MADE,
    counts: {
      created: 1,
      changed: events.length,
      restored: 0,
      extended: 4,
    },
    lastLedger: 1000,
    lastClosedAt: "2026-12-28T20:58:05Z",
    ...parts,
  };
}

test.each([
  {
    about: "whoever sent it, for an address made from its own",
    parts: { deployer: ACCOUNT },
    maker: ACCOUNT,
  },
  {
    about: "the one who agreed to it, when another sent it",
    parts: { source: RELAYER, deployer: ACCOUNT },
    maker: ACCOUNT,
  },
  {
    about: "a wallet that is a contract itself",
    parts: { source: RELAYER, deployer: WALLET },
    maker: WALLET,
  },
  {
    about: "whoever asked a contract to make it",
    parts: { called: FACTORY, functionName: "create" },
    maker: ACCOUNT,
  },
  {
    about: "whoever set up the contract of a token",
    parts: { code: "token" },
    maker: ACCOUNT,
  },
])("the maker is $about", ({ parts, maker }) => {
  expect(makerOf(event("created", 100, parts))).toBe(maker);
});

test("only a contract with code of its own can tell all its changes", () => {
  expect(ownCodeOf({ kind: "wasm", wasmHash: FIRST })).toBe(FIRST);
  expect(
    ownCodeOf({ kind: "wasm", wasmHash: FIRST, lender: FACTORY }),
  ).toBeUndefined();
  expect(ownCodeOf({ kind: "stellarAsset" })).toBeUndefined();
});

test("borrowed code names the contract that keeps it", () => {
  expect(lenderIn(`${FACTORY}:v1:beta`)).toBe(FACTORY);
  expect(lenderIn(FIRST)).toBeUndefined();
  expect(lenderIn("token")).toBeUndefined();
});

// the index ends at ledger 1000
const WITHIN = { lastWritten: 1000 };
const SINCE = { lastWritten: 1200 };

test.each([
  { about: "it knows all", page: answer(), now: { ...SINCE, ownCode: FIRST } },
  {
    about: "it knows the last change",
    page: answer({ events: [CHANGE] }),
    now: { ...SINCE, ownCode: SECOND },
  },
  {
    about: "nobody says what it runs",
    page: answer(),
    now: SINCE,
  },
  {
    about: "it is ahead of what was said before",
    page: answer({ events: [CHANGE] }),
    now: { ...WITHIN, ownCode: FIRST },
  },
  {
    about: "nobody says when it was written",
    page: answer({ made: undefined }),
    now: { ownCode: FIRST },
  },
])("the index misses nothing to look for: $about", ({ page, now }) => {
  expect(gapAfter(page, now)).toBeUndefined();
});

test.each([
  {
    about: "it runs other code by now",
    page: answer({ events: [CHANGE] }),
    ownCode: THIRD,
  },
  {
    about: "it is younger",
    page: answer({ made: undefined }),
    ownCode: undefined,
  },
])("what the index misses is in the ledgers after it: $about", (known) => {
  const { page, ownCode } = known;

  expect(gapAfter(page, { ...SINCE, ownCode })).toEqual({
    lastWritten: 1200,
    indexedTo: 1000,
  });
});

const later = event("changed", 1100, { code: THIRD });
const young = event("created", 1050, { code: FIRST });

test.each([
  { about: "it was not written since", now: WITHIN, all: true },
  { about: "it was written since", now: SINCE, all: false },
  { about: "nobody says when it was written", now: {}, all: false },
  {
    about: "the archive was read back to it",
    now: SINCE,
    recent: { events: [later], isWhole: true },
    all: true,
  },
  {
    about: "the archive led no further back",
    now: SINCE,
    recent: { events: [later], isWhole: false },
    all: false,
  },
])("whether a change can be missing: $about", ({ now, recent, all }) => {
  expect(knowsAllChanges(answer(), recent, now)).toBe(all);
});

const MANY = answer({
  events: [CHANGE],
  nextCursor: "200-1",
  counts: { created: 1, changed: 21, restored: 0, extended: 0 },
});

test.each([
  {
    about: "never",
    page: answer(),
    now: { ...WITHIN, ownCode: FIRST },
    told: { times: 0, counted: "all" },
  },
  {
    about: "never as far as the index knows, and it could be changed back",
    page: answer(),
    now: { ...SINCE, ownCode: FIRST },
    told: { times: 0, counted: "indexed" },
  },
  {
    about: "as often as the index counts",
    page: MANY,
    now: { ...WITHIN, ownCode: SECOND },
    told: { times: 21, counted: "all", last: CHANGE },
  },
  {
    about: "as often as the index counts, or more by now",
    page: MANY,
    now: { ...SINCE, ownCode: SECOND },
    told: { times: 21, counted: "indexed", last: CHANGE },
  },
  {
    about: "as the index says, where the rest is older than that",
    page: answer({ events: [CHANGE] }),
    now: { ...WITHIN, ownCode: FIRST },
    told: { times: 1, counted: "all", last: CHANGE },
  },
  {
    about: "once more, in a ledger after the index",
    page: answer({ events: [CHANGE] }),
    recent: { events: [later], isWhole: true },
    now: { ...SINCE, ownCode: THIRD },
    told: { times: 2, counted: "all", last: later },
  },
  {
    about: "once more, and nobody knows by whom",
    page: answer({ events: [CHANGE] }),
    now: { ...SINCE, ownCode: THIRD },
    told: { times: 2, counted: "some" },
  },
  {
    about: "once more, and more often if the archive led further back",
    page: answer({ events: [CHANGE] }),
    recent: { events: [later], isWhole: false },
    now: { ...SINCE, ownCode: THIRD },
    told: { times: 2, counted: "some", last: later },
  },
  {
    about: "never, for one that is younger than the index",
    page: answer({ made: undefined }),
    recent: { events: [young], isWhole: true },
    now: { ...SINCE, ownCode: FIRST },
    told: { times: 0, counted: "all" },
  },
  {
    about: "once at least, where its beginning was not found",
    page: answer({ made: undefined }),
    recent: { events: [later], isWhole: false },
    now: { ...SINCE, ownCode: THIRD },
    told: { times: 1, counted: "some", last: later },
  },
])("how often the code changed: $about", ({ page, recent, now, told }) => {
  expect(codeChanges(page, recent, now)).toEqual(told);
});

test("nobody knows how often when it is younger than the index", () => {
  const page = answer({ made: undefined });

  expect(
    codeChanges(page, undefined, { ...SINCE, ownCode: FIRST }),
  ).toBeUndefined();
});

test("says what happened without anybody knowing by whom", () => {
  const isYounger = answer({ made: undefined });
  const now = (ownCode?: string) => ({ ...SINCE, ownCode });

  expect(untoldIn(answer(), undefined, now(FIRST))).toBeUndefined();
  expect(untoldIn(answer(), undefined, now())).toBeUndefined();
  expect(untoldIn(answer(), undefined, now(SECOND))).toBe("changed");
  expect(untoldIn(isYounger, undefined, now(FIRST))).toBe("created");
  expect(
    untoldIn(isYounger, { events: [young], isWhole: true }, now(FIRST)),
  ).toBeUndefined();
  expect(
    untoldIn(isYounger, { events: [later], isWhole: false }, now(THIRD)),
  ).toBe("created");
});

test("counts what the archive adds", () => {
  const page = answer({ events: [CHANGE] });

  expect(sizesOf(page, [])).toEqual({ all: 6, ofCode: 1 });
  expect(sizesOf(page, [later])).toEqual({ all: 7, ofCode: 2 });
});

test("counts nothing from a beginning that nobody knows", () => {
  const none = { created: 0, changed: 0, restored: 0, extended: 0 };
  const page = answer({ made: undefined, counts: none });

  expect(sizesOf(page, [])).toEqual({});
  expect(sizesOf(page, [later])).toEqual({});
  expect(sizesOf(page, [later, young])).toEqual({ all: 2, ofCode: 1 });
});

test("finds who gave a contract the time that it has left", () => {
  const extended = event("extended", 300, { until: 900 });
  const events = [event("changed", 400, { code: SECOND }), extended, MADE];

  expect(lastRenewal(events, 900)).toBe(extended);
  expect(lastRenewal(events, 0)).toBe(extended);
  expect(lastRenewal(events, 950)).toBe("later");
  expect(lastRenewal([MADE], 500)).toBe(MADE);
  expect(lastRenewal([CHANGE], 500)).toBeUndefined();
});

test("leads to the transaction by way of its ledger", () => {
  expect(pathTo(CHANGE)).toBe(`/tx/${CHANGE.txHash}?ledger=200`);
});

test("says on which day the index ends", () => {
  expect(endOf(answer())).toBe("Dec 28, 2026");
});
