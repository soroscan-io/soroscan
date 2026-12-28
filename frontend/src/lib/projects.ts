import { sum } from "@/lib/contract-activity";
import type { CountedContract } from "@/lib/indexer/client";
import type { Award, Labels, Project } from "@/lib/labels";
import { appPath } from "@/lib/network";

/** Projects of one sort, which share a tab. */
export interface ProjectGroup {
  /** its name in the url */
  tab: string;
  title: string;
  /** what they offer, for the line under the title of the page */
  about: string;
  /** missing for the group that has all of them */
  kinds?: string[];
  /** what to search for in it, each of which finds a few */
  words: string[];
  /** what a search engine shows of the tab */
  seo: { title: string; description: string };
}

const ALL: ProjectGroup = {
  tab: "all",
  title: "All",
  about:
    "Who builds on Stellar, what they offer, and which contracts are theirs.",
  words: ["swap", "lend", "interest", "euro", "wallet", "game"],
  seo: {
    title: "Projects on Stellar - Soroscan",
    description:
      "Who builds on Stellar, what they offer, which contracts, tokens and accounts are theirs, and how much they are used.",
  },
};

/** Has every kind that is newer than this list. */
const REST: ProjectGroup = {
  tab: "more",
  title: "More",
  about: "Everything else that people build on Stellar.",
  kinds: [],
  words: [],
  seo: {
    title: "More projects on Stellar - Soroscan",
    description:
      "Everything else that people build on Stellar, with contracts, tokens and accounts.",
  },
};

export const GROUPS: ProjectGroup[] = [
  ALL,
  {
    tab: "defi",
    title: "DeFi",
    about: "Lend, borrow, swap and save, with contracts in place of a bank.",
    kinds: ["defi"],
    words: ["swap", "lend", "interest"],
    seo: {
      title: "DeFi projects on Stellar - Soroscan",
      description:
        "Where people lend, borrow, swap and save on Stellar, with contracts in place of a bank, and how much each project is used.",
    },
  },
  {
    tab: "stablecoins",
    title: "Stablecoins",
    about: "Tokens that follow the price of a currency, such as the US dollar.",
    kinds: ["stablecoin"],
    words: ["dollar", "euro"],
    seo: {
      title: "Stablecoins on Stellar - Soroscan",
      description:
        "Tokens on Stellar that follow the price of a currency, such as the US dollar, and who issues them.",
    },
  },
  {
    tab: "payments",
    title: "Payments",
    about: "Hold money, send it, and turn it into cash and back.",
    kinds: ["payments", "wallet", "exchange"],
    words: ["wallet", "exchange", "bank"],
    seo: {
      title: "Wallets, exchanges and payments on Stellar - Soroscan",
      description:
        "Where people hold money on Stellar, send it, and turn it into cash and back.",
    },
  },
  {
    tab: "rwa",
    title: "Real-world assets",
    about:
      "Shares of funds, bonds and other things from outside the network, as tokens.",
    kinds: ["rwa"],
    words: ["fund", "bond", "euro"],
    seo: {
      title: "Real-world assets on Stellar - Soroscan",
      description:
        "Who brings shares of funds, bonds and other things from outside the network to Stellar, and the tokens that stand for them.",
    },
  },
  {
    tab: "apps",
    title: "Apps",
    about: "Games, and apps for work, learning, art and more.",
    kinds: ["app", "game"],
    words: ["game", "learn", "art"],
    seo: {
      title: "Apps and games on Stellar - Soroscan",
      description:
        "Games, and apps for work, learning, art and more, that people build on Stellar.",
    },
  },
  {
    tab: "infrastructure",
    title: "Infrastructure",
    about:
      "What other projects build on: ways to other networks, prices from outside, tools and services.",
    kinds: ["bridge", "oracle", "tool", "service", "foundation"],
    words: ["bridge", "price", "tool"],
    seo: {
      title: "Bridges, oracles and tools on Stellar - Soroscan",
      description:
        "What other projects on Stellar build on: ways to other networks, prices from outside, tools and services.",
    },
  },
  REST,
];

export function projectPath({ id }: Pick<Project, "id">): string {
  return appPath(`/project/${id}`);
}

/** The one that it shares with projects of the same sort. */
export function groupOf({ kind }: Project): ProjectGroup {
  return GROUPS.find(({ kinds }) => kinds?.includes(kind)) ?? REST;
}

/** Where all of the same kind are. */
export function kindPath(project: Project): string {
  const { tab, kinds = [] } = groupOf(project);
  const { kind } = project;
  const only = kinds.length === 1 ? undefined : { q: kind };
  return appPath(`/projects?${new URLSearchParams({ tab, ...only })}`);
}

export function isIn(group: ProjectGroup, project: Project): boolean {
  return group === ALL || group === groupOf(project);
}

/** Those that any of the projects is in, the one of all of them first. */
export function groupsOf(projects: Project[]): ProjectGroup[] {
  return GROUPS.filter((group) =>
    projects.some((project) => isIn(group, project)),
  );
}

const KIND_WORDS = new Map([
  ["defi", "DeFi"],
  ["rwa", "Real-world assets"],
]);

/** What a project is, in a word or two. */
export function kindWord(kind: string): string {
  return KIND_WORDS.get(kind) ?? kind.charAt(0).toUpperCase() + kind.slice(1);
}

const PROGRAM_WORDS = new Map([
  ["scf-build", "Build Award"],
  ["scf-legacy", "Legacy Award"],
  ["scf-liquidity", "Liquidity Award"],
  ["scf-public-goods", "Public Goods Award"],
]);

/** What an award is called by those who gave it. */
export function awardWord({ program }: Award): string {
  return PROGRAM_WORDS.get(program) ?? "Award";
}

/** What it got from the Stellar Community Fund. */
export function communityAwardsOf({ funding = [] }: Project): Award[] {
  return funding.filter(({ program }) => program.startsWith("scf-"));
}

export function contractsOf({ addresses }: Project): string[] {
  return addresses.filter((address) => address.startsWith("C"));
}

/** Its accounts, without those that only issue the tokens it names anyway. */
export function accountsOf(
  { addresses, tokens }: Project,
  names: Labels["names"],
): string[] {
  const issuers = new Set(tokens.map(({ issuer }) => issuer));
  return addresses.filter(
    (address) =>
      !address.startsWith("C") &&
      !(issuers.has(address) && names.get(address)?.kind === "issuer"),
  );
}

/** How much several contracts were used within a period, taken together. */
export interface TotalUse extends Pick<
  CountedContract,
  "calls" | "callsBefore" | "firstCalledAt" | "inUseSince" | "steps"
> {
  /** how many of them were called at all */
  called: number;
}

/** Nothing for no contracts, which is something else than no calls. */
export function addUp(
  contracts: string[],
  counts: ReadonlyMap<string, CountedContract>,
): TotalUse | undefined {
  const all = contracts.map((contract) => counts.get(contract)!);
  if (all.length === 0) {
    return undefined;
  }
  const [oldest] = all
    .filter(({ inUseSince }) => inUseSince !== undefined)
    .toSorted((a, b) => Date.parse(a.inUseSince!) - Date.parse(b.inUseSince!));
  return {
    calls: sum(all.map(({ calls }) => calls)),
    callsBefore: all.some(({ callsBefore }) => callsBefore === undefined)
      ? undefined
      : sum(all.map(({ callsBefore = 0 }) => callsBefore)),
    // together they are as old as the oldest of them
    firstCalledAt: oldest?.firstCalledAt,
    inUseSince: oldest?.inUseSince,
    steps: all[0].steps.map((_, index) =>
      sum(all.map(({ steps }) => steps[index])),
    ),
    called: all.filter(({ calls }) => calls > 0).length,
  };
}

interface Called {
  name: string;
  calls?: number;
  /** something newer took its place */
  isOld?: boolean;
}

/** Whoever nobody called stands by name, as all do before they are counted. */
export function mostCalledFirst<Row extends Called>(rows: Row[]): Row[] {
  return rows.toSorted(
    (a, b) =>
      (b.calls ?? 0) - (a.calls ?? 0) ||
      Number(a.isOld ?? false) - Number(b.isOld ?? false) ||
      a.name.localeCompare(b.name),
  );
}

/** Where a link leads, for a reader who wants to know before following it. */
export function placeOf(link: string, hasPath = false): string {
  const { host, pathname } = new URL(link);
  const domain = host.replace(/^www\./, "");
  return hasPath ? domain + pathname.replace(/\/$/, "") : domain;
}
