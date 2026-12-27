import { expect, test } from "vitest";
import type { AccountRecord, AssetStatRecord } from "@/lib/horizon/client";
import { NO_LABELS, type KnownName } from "@/lib/labels";
import {
  judge,
  rivalOf,
  verdictOf,
  type Finding,
  type TokenFacts,
} from "./token-check";

const USDC = 10_000_000n;
const NOW = Date.UTC(2026, 11, 26);
const source = "https://bank.example/.well-known/stellar.toml";

function account(
  weights: number[],
  medium = 0,
  domain?: string,
): AccountRecord {
  return {
    id: "GISSUER",
    account_id: "GISSUER",
    last_modified_ledger: 1,
    flags: {
      auth_required: false,
      auth_revocable: false,
      auth_immutable: false,
      auth_clawback_enabled: false,
    },
    sequence: "1",
    subentry_count: 0,
    balances: [],
    signers: weights.map((weight, i) => ({
      key: `G${i}`,
      weight,
      type: "ed25519_public_key",
    })),
    thresholds: {
      low_threshold: 0,
      med_threshold: medium,
      high_threshold: medium,
    },
    home_domain: domain,
  };
}

const FINE: TokenFacts = {
  code: "ABC",
  holders: 500,
  flags: {},
  mark: {},
  issuer: account([0]),
  admin: null,
  openedAt: "2024-01-01T00:00:00Z",
  website: "abc.example",
  rival: null,
  namesakes: 0,
  roundTrip: 99n * USDC,
  now: NOW,
};

const find = (facts: Partial<TokenFacts>, id: string): Finding =>
  judge({ ...FINE, ...facts }).find((finding) => finding.id === id)!;
const levelOf = (facts: Partial<TokenFacts>, id: string) =>
  find(facts, id).level;
const overall = (facts: Partial<TokenFacts>) =>
  verdictOf(judge({ ...FINE, ...facts })).level;

const REPORT = { note: "Sells a copy.", source };

test("a token without a flaw shows no warning", () => {
  expect(overall({})).toBe("ok");
});

test("a serious sign always wins", () => {
  expect(overall({ mark: { report: REPORT } })).toBe("bad");
  expect(overall({ issuer: null })).toBe("bad");
  expect(overall({ roundTrip: null })).toBe("bad");
  expect(overall({ roundTrip: 40n * USDC })).toBe("bad");
  expect(
    overall({ rival: { issuer: "GREAL", holders: 2_000_000, name: "Circle" } }),
  ).toBe("bad");
});

test("the share of a fund is no trap because nobody trades it here", () => {
  const share = { roundTrip: null, isBoughtFromIssuer: true };
  expect(find(share, "sale")).toMatchObject({
    level: "note",
    title: "Not traded here",
    text: "Tokens like this are bought from the issuer and given back to it.",
  });
  expect(overall(share)).toBe("ok");
  // every other sign counts as before
  expect(overall({ ...share, mark: { report: REPORT } })).toBe("bad");
  expect(levelOf({ ...share, roundTrip: 40n * USDC }, "sale")).toBe("bad");
  expect(levelOf({ ...share, roundTrip: undefined }, "sale")).toBe("unknown");
  expect(find({ roundTrip: null }, "sale").title).toBe("Cannot be sold");
});

test("what could not be read is never shown as a good answer", () => {
  expect(levelOf({ mark: undefined }, "reports")).toBe("unknown");
  expect(levelOf({ website: undefined }, "issuer")).toBe("unknown");
  expect(levelOf({ rival: undefined }, "same-name")).toBe("unknown");
  expect(levelOf({ roundTrip: undefined }, "sale")).toBe("unknown");
  expect(levelOf({ issuer: undefined }, "supply")).toBe("unknown");
  expect(levelOf({ openedAt: undefined }, "age")).toBe("unknown");
  expect(
    overall({ mark: undefined, rival: undefined, roundTrip: undefined }),
  ).toBe("warn");
});

test("no report is told without calling it a good sign", () => {
  expect(levelOf({}, "reports")).toBe("note");
});

test("says where the token claims to come from", () => {
  const nowhere = { issuer: account([1]), website: null };
  expect(find(nowhere, "issuer").text).toContain("names no website");
  const claimed = { issuer: account([1], 0, "bank.example"), website: null };
  expect(find(claimed, "issuer")).toMatchObject({
    level: "warn",
    text: expect.stringContaining("bank.example, but that website does not"),
  });
  const known = { mark: { known: { name: "Bank", kind: "issuer", source } } };
  expect(find({ ...known, website: null }, "issuer")).toMatchObject({
    level: "ok",
    text: expect.stringContaining("Bank"),
  });
});

test("an issuer that its own project warns about speaks against a token", () => {
  const known: KnownName = {
    name: "Old Bank (do not use)",
    kind: "issuer",
    source,
    tags: ["old", "do-not-use"],
  };
  const facts = { mark: { known }, issuer: account([1]) };
  expect(find(facts, "issuer")).toMatchObject({
    level: "bad",
    text: "Old Bank (do not use) is the issuer, and its own project says not to use it.",
  });
  expect(overall(facts)).toBe("bad");
  // its powers are not the usual ones of a large company
  expect(levelOf({ ...facts, holders: 700_000 }, "supply")).toBe("warn");
  // and nobody reported it
  expect(levelOf(facts, "reports")).toBe("note");
});

test("a reported website is a danger, and what it confirms counts for nothing", () => {
  const listed = { website: "bad.example", reportedWebsite: "bad.example" };
  const named = {
    issuer: account([1], 0, "bad.example"),
    website: null,
    reportedWebsite: "bad.example",
  };
  for (const facts of [listed, named]) {
    expect(find(facts, "reports")).toMatchObject({
      level: "bad",
      text: "Its website, bad.example, is on the public list of reported websites, with evidence.",
    });
    expect(find(facts, "issuer")).toMatchObject({
      level: "warn",
      text: "Its website was reported, so it is unclear who made this token.",
    });
  }
  // a reported issuer matters more than its website
  expect(find({ ...listed, mark: { report: REPORT } }, "reports").text).toBe(
    "The issuer is on the public list of reported addresses, with evidence.",
  );
});

test("a token cannot be the real XLM", () => {
  for (const code of ["XLM", "Xlm"]) {
    expect(find({ code }, "same-name")).toMatchObject({
      level: "bad",
      other: { code: "XLM" },
    });
  }
});

test("the rival is the most held one that nobody warns about", () => {
  const held = (asset_issuer: string, authorized: number) =>
    ({
      asset_type: "credit_alphanum4",
      asset_code: "ABC",
      asset_issuer,
      accounts: { authorized },
    }) satisfies AssetStatRecord;
  const all = [held("GFAKE", 9000), held("GREAL", 5000), held("GTHIS", 40)];
  const known = { name: "Bank", kind: "issuer", source };
  const labels = {
    names: new Map([["GREAL", known]]),
    reports: new Map([["GFAKE", REPORT]]),
  };

  expect(rivalOf({ code: "ABC", issuer: "GTHIS" }, all, labels)).toEqual({
    issuer: "GREAL",
    holders: 5000,
    name: "Bank",
  });
  expect(rivalOf({ code: "ABC", issuer: "GREAL" }, all, labels)).toBeNull();
  expect(rivalOf({ code: "ABC", issuer: "GFAKE" }, all, labels)).toBeNull();
  expect(
    rivalOf({ code: "ABC", issuer: "GTHIS" }, all, NO_LABELS),
  ).toMatchObject({ issuer: "GFAKE", holders: 9000 });
  // nor is it one that its own project gave up
  const old: KnownName = { ...known, tags: ["do-not-use"] };
  const names = new Map([["GFAKE", old]]);
  expect(
    rivalOf({ code: "ABC", issuer: "GTHIS" }, all, {
      names,
      reports: new Map(),
    }),
  ).toMatchObject({ issuer: "GREAL" });
});

test("compares with the token of the same name that most accounts hold", () => {
  const close = find({ rival: { issuer: "GREAL", holders: 900 } }, "same-name");
  expect(close.level).toBe("warn");
  expect(close.text).toBe(
    "The ABC of another issuer has 900 holders. This one has 500.",
  );
  expect(close.other).toEqual({ code: "ABC", issuer: "GREAL" });
  expect(find({ namesakes: 600 }, "same-name").text).toContain(
    "There are 600 other tokens with the same name",
  );
});

test("tells what is lost by buying and selling at once", () => {
  expect(levelOf({ roundTrip: 97n * USDC }, "sale")).toBe("ok");
  const hard = find({ roundTrip: 875_600_000n }, "sale");
  expect(hard.level).toBe("warn");
  expect(hard.text).toContain("12.44 of every 100 USDC are lost");
  // two trades in a row can even win a little
  expect(levelOf({ roundTrip: 101n * USDC }, "sale")).toBe("ok");
});

test("names the powers an issuer kept", () => {
  const flags = { auth_revocable: true, auth_clawback_enabled: true };
  expect(find({ flags, issuer: account([1]) }, "control")).toMatchObject({
    level: "warn",
    text: expect.stringContaining("freeze balances and take tokens back"),
  });
  expect(find({ flags: { auth_immutable: true } }, "control").text).toContain(
    "that rule is locked",
  );
});

test("nobody can use a power that needs the signature of a locked issuer", () => {
  const flags = { auth_revocable: true };
  expect(find({ flags }, "control")).toMatchObject({
    level: "note",
    text: "The issuer is locked, so nobody can freeze balances anymore.",
  });
  const admin = { address: "CADMIN", isKnown: false };
  expect(levelOf({ flags, admin }, "control")).toBe("warn");
});

test("powers only inform when the token is large, old and confirmed", () => {
  const large = {
    flags: { auth_revocable: true },
    issuer: account([1]),
    holders: 700_000,
  };
  expect(overall(large)).toBe("ok");
  expect(levelOf(large, "supply")).toBe("note");
  expect(levelOf({ ...large, website: null }, "supply")).toBe("warn");
  expect(levelOf({ ...large, mark: { report: REPORT } }, "supply")).toBe(
    "warn",
  );
  expect(levelOf({ ...large, reportedWebsite: "a.example" }, "supply")).toBe(
    "warn",
  );
  expect(levelOf({ ...large, openedAt: undefined }, "supply")).toBe("warn");
  expect(levelOf({ ...large, roundTrip: undefined }, "supply")).toBe("warn");
  expect(levelOf({ ...large, holders: 700 }, "supply")).toBe("warn");
});

test("the supply is locked when nobody can sign for the issuer", () => {
  expect(levelOf({ issuer: account([0]) }, "supply")).toBe("ok");
  expect(levelOf({ issuer: account([1, 1], 3) }, "supply")).toBe("ok");
  expect(levelOf({ issuer: account([1, 2], 3) }, "supply")).toBe("warn");
});

test("a locked issuer promises nothing while somebody else can make more", () => {
  const contract = { address: "CADMIN", isKnown: false };
  expect(find({ admin: contract }, "supply")).toEqual({
    id: "supply",
    title: "Supply",
    level: "warn",
    text: "The issuer is locked, but one contract can still make more:",
    who: "CADMIN",
  });
  expect(
    find({ admin: { address: "GADMIN", isKnown: false } }, "supply").text,
  ).toContain("one account can still make more");
  expect(levelOf({ admin: { ...contract, isKnown: true } }, "supply")).toBe(
    "note",
  );
  expect(levelOf({ admin: undefined }, "supply")).toBe("unknown");
  // where the issuer itself can make more, nobody else matters
  expect(
    find({ issuer: account([1]), admin: undefined }, "supply").who,
  ).toBeUndefined();
});

test("a name that differs in nothing but capitals is another token", () => {
  const original = { code: "yBTC", issuer: "GREAL" };
  expect(find({ code: "YBTC", original }, "same-name")).toMatchObject({
    level: "bad",
    text: expect.stringContaining("is written yBTC"),
    other: original,
  });
});

test("a closed issuer does not lock the supply", () => {
  expect(levelOf({ issuer: null }, "supply")).toBe("warn");
});

test("a young issuer is a warning", () => {
  const openedAt = "2026-11-25T16:17:40Z";
  expect(find({ openedAt }, "age")).toMatchObject({
    level: "warn",
    text: "The issuer account was opened only 30 days ago.",
  });
  expect(find({}, "age").text).toBe("The issuer account is 2 years old.");
});

test("the most serious finding comes first", () => {
  const [first] = judge({ ...FINE, issuer: account([1]), roundTrip: null });
  expect(first.id).toBe("sale");
});
