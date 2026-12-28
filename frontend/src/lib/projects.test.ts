import { expect, test } from "vitest";
import type { CountedContract } from "@/lib/indexer/client";
import type { Project } from "@/lib/labels";
import {
  accountsOf,
  addUp,
  awardWord,
  communityAwardsOf,
  contractsOf,
  groupOf,
  GROUPS,
  groupsOf,
  isIn,
  kindPath,
  kindWord,
  mostCalledFirst,
  placeOf,
  projectPath,
} from "./projects";

const POOL = "CPOOL";
const ROUTER = "CROUTER";
const ISSUER = "GISSUER";
const TREASURY = "GTREASURY";

const BLEND: Project = {
  id: "blend",
  name: "Blend",
  kind: "defi",
  about: "People lend and borrow tokens here, without a bank in between.",
  tokens: [{ code: "BLND", issuer: ISSUER }],
  addresses: [ISSUER, POOL, TREASURY, ROUTER],
};
const ofKind = (kind: string): Project => ({ ...BLEND, id: kind, kind });

test.each([
  ["defi", "defi", "DeFi"],
  ["rwa", "rwa", "Real-world assets"],
  ["stablecoin", "stablecoins", "Stablecoin"],
  ["payments", "payments", "Payments"],
  ["wallet", "payments", "Wallet"],
  ["exchange", "payments", "Exchange"],
  ["bridge", "infrastructure", "Bridge"],
  ["oracle", "infrastructure", "Oracle"],
  ["tool", "infrastructure", "Tool"],
  ["service", "infrastructure", "Service"],
  ["foundation", "infrastructure", "Foundation"],
  ["game", "apps", "Game"],
  ["app", "apps", "App"],
  // a kind that the list got after this site was made
  ["insurance", "more", "Insurance"],
])("a project of the kind %s is in the tab %s", (kind, tab, word) => {
  const project = ofKind(kind);
  const tabs = GROUPS.filter((group) => isIn(group, project)).map(
    (group) => group.tab,
  );
  expect(tabs).toEqual(["all", tab]);
  expect(groupOf(project).tab).toBe(tab);
  expect(kindWord(kind)).toBe(word);
});

test("a kind leads to all projects of that kind", () => {
  expect(kindPath(ofKind("defi"))).toBe("/projects?tab=defi");
  // the tab has others too
  expect(kindPath(ofKind("wallet"))).toBe("/projects?tab=payments&q=wallet");
  expect(kindPath(ofKind("insurance"))).toBe("/projects?tab=more&q=insurance");
});

test("a group that nobody is in has no tab", () => {
  const tabsOf = (...kinds: string[]) =>
    groupsOf(kinds.map(ofKind)).map(({ tab }) => tab);
  expect(tabsOf("oracle", "defi", "bridge")).toEqual([
    "all",
    "defi",
    "infrastructure",
  ]);
  expect(tabsOf("insurance")).toEqual(["all", "more"]);
});

test("every tab says something else about itself", () => {
  for (const wordsOf of [
    (group: (typeof GROUPS)[number]) => group.title,
    (group: (typeof GROUPS)[number]) => group.about,
    (group: (typeof GROUPS)[number]) => group.seo.title,
    (group: (typeof GROUPS)[number]) => group.seo.description,
  ]) {
    expect(new Set(GROUPS.map(wordsOf)).size).toBe(GROUPS.length);
  }
});

test("an account that only issues the tokens of a project is not listed twice", () => {
  const source = "https://blend.example";
  const known = (address: string, kind: string) =>
    [address, { name: "Blend", kind, source }] as const;
  const accounts = (kind: string, tokens = BLEND.tokens) =>
    accountsOf(
      { ...BLEND, tokens },
      new Map([known(ISSUER, kind), known(TREASURY, "service")]),
    );
  expect(accounts("issuer")).toEqual([TREASURY]);
  // it does more than that, or its token is not there
  expect(accounts("exchange")).toEqual([ISSUER, TREASURY]);
  expect(accounts("issuer", [])).toEqual([ISSUER, TREASURY]);
  expect(contractsOf(BLEND)).toEqual([POOL, ROUTER]);
});

test("an award is called what those who gave it call it", () => {
  const source = "https://fund.example";
  const award = (program: string) => ({ program, round: "#1", source });
  expect(
    ["scf-build", "scf-legacy", "scf-liquidity", "scf-public-goods"].map(
      (program) => awardWord(award(program)),
    ),
  ).toEqual([
    "Build Award",
    "Legacy Award",
    "Liquidity Award",
    "Public Goods Award",
  ]);
  // a program that the list got after this site was made
  expect(awardWord(award("scf-research"))).toBe("Award");

  const funding = [award("scf-build"), award("somebody-else")];
  expect(communityAwardsOf({ ...BLEND, funding })).toEqual([funding[0]]);
  expect(communityAwardsOf(BLEND)).toEqual([]);
});

function countsOf(...entries: Partial<CountedContract>[]) {
  const counted = entries.map((entry, index) => ({
    contract: `C${index}`,
    calls: 0,
    callsBefore: 0,
    steps: [0, 0],
    ...entry,
  }));
  return addUp(
    counted.map(({ contract }) => contract),
    new Map(counted.map((entry) => [entry.contract, entry])),
  );
}

test("the use of a project is that of all its contracts together", () => {
  expect(
    countsOf(
      {
        calls: 30,
        callsBefore: 10,
        steps: [10, 20],
        inUseSince: "2024-07-01T12:00:00Z",
      },
      {},
      {
        calls: 5,
        callsBefore: 0,
        steps: [0, 5],
        inUseSince: "2026-12-26T09:00:00Z",
        firstCalledAt: "2026-12-26T09:00:00Z",
      },
    ),
  ).toEqual({
    calls: 35,
    callsBefore: 10,
    steps: [10, 25],
    called: 2,
    inUseSince: "2024-07-01T12:00:00Z",
    // it was there before its newest contract
    firstCalledAt: undefined,
  });
});

test("a project is new as long as each of its contracts is", () => {
  const at = (inUseSince: string) => ({
    calls: 1,
    steps: [0, 1],
    inUseSince,
    firstCalledAt: inUseSince,
  });
  expect(
    countsOf(at("2026-12-26T09:00:00Z"), at("2026-12-25T23:00:00Z"), {}),
  ).toMatchObject({ firstCalledAt: "2026-12-25T23:00:00Z", called: 2 });
});

test("a number that is not known for one contract is not known for all", () => {
  expect(
    countsOf({ calls: 3, callsBefore: 7 }, { calls: 4, callsBefore: undefined })
      ?.callsBefore,
  ).toBeUndefined();
});

test("without a contract there is no number, which is not the same as none", () => {
  expect(countsOf()).toBeUndefined();
  expect(countsOf({})).toMatchObject({ calls: 0, called: 0 });
  expect(countsOf({})?.inUseSince).toBeUndefined();
});

test("the most called stand first, and those without a call by name", () => {
  const order = (...rows: Parameters<typeof mostCalledFirst>[0]) =>
    mostCalledFirst(rows).map(({ name }) => name);
  expect(
    order(
      { name: "Zenex", calls: 0 },
      { name: "kraken" },
      { name: "Soroswap", calls: 7 },
      { name: "Agama", calls: 0 },
      { name: "Aquarius", calls: 12 },
      { name: "Blend", calls: 7 },
      { name: "Circle" },
    ),
  ).toEqual([
    "Aquarius",
    "Blend",
    "Soroswap",
    "Agama",
    "Circle",
    "kraken",
    "Zenex",
  ]);
  // what is out of use goes last, unless it is called more
  expect(
    order(
      { name: "Pool 1", isOld: true },
      { name: "Pool 2", isOld: true, calls: 3 },
      { name: "Pool 3" },
      { name: "Pool 4", calls: 3 },
    ),
  ).toEqual(["Pool 4", "Pool 2", "Pool 3", "Pool 1"]);
});

test.each([
  ["https://www.blend.capital/", "blend.capital", "blend.capital"],
  ["https://www.kraken.com", "kraken.com", "kraken.com"],
  ["https://xoxno.com/docs/", "xoxno.com", "xoxno.com/docs"],
  [
    "https://github.com/blend-capital",
    "github.com",
    "github.com/blend-capital",
  ],
  [
    "https://docs.example:8443/a?b=c#d",
    "docs.example:8443",
    "docs.example:8443/a",
  ],
  // nobody is told that this leads to the bank
  ["https://bank.example@evil.example/a", "evil.example", "evil.example/a"],
])("%s is said to lead to %s", (link, domain, page) => {
  expect(placeOf(link)).toBe(domain);
  expect(placeOf(link, true)).toBe(page);
});

test("a project has a page of its own", () => {
  expect(projectPath(BLEND)).toBe("/project/blend");
});
