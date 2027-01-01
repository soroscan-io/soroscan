import { formatDate, formatMonth } from "@/lib/format";
import type { CountedContract } from "@/lib/indexer/client";
import type { Project } from "@/lib/labels";
import {
  addUp,
  communityAwardsOf,
  contractsOf,
  groupOf,
  mostCalledFirst,
  type TotalUse,
} from "@/lib/projects";

/** A project in a list, with how much it was called within 7 days. */
export interface ProjectEntry {
  project: Project;
  name: string;
  /** how many it has */
  contracts: number;
  /** missing without a contract, and as long as they are not counted */
  use?: TotalUse;
  calls?: number;
  /** what they keep in dollars, missing where that is nothing or not known */
  worth?: bigint;
}

export function entriesOf(
  projects: Project[],
  counts?: ReadonlyMap<string, CountedContract>,
): ProjectEntry[] {
  return projects.map((project) => {
    const own = contractsOf(project);
    const use = counts && addUp(own, counts);
    return {
      project,
      name: project.name,
      contracts: own.length,
      use,
      calls: use?.calls,
    };
  });
}

/** What a list can be kept to, by its name in the url. */
export type Filter = "called" | "token" | "open-source" | "funded";

export const FILTERS: Record<
  Filter,
  {
    label: string;
    /** goes on from "Only those" */
    words: string;
    isMet: (entry: ProjectEntry) => boolean;
  }
> = {
  called: {
    label: "Called this week",
    words: "called this week",
    isMet: ({ calls = 0 }) => calls > 0,
  },
  token: {
    label: "Has a token",
    words: "with a token",
    isMet: ({ project }) => project.tokens.length > 0,
  },
  "open-source": {
    label: "Open source",
    words: "with open source code",
    isMet: ({ project }) => project.sourceCode !== undefined,
  },
  funded: {
    label: "Funded by SCF",
    words: "funded by the Stellar Community Fund",
    isMet: ({ project }) => communityAwardsOf(project).length > 0,
  },
};

/** Those that meet all filters. */
export function kept(entries: ProjectEntry[], filters: Filter[]) {
  return entries.filter((entry) =>
    filters.every((filter) => FILTERS[filter].isMet(entry)),
  );
}

/** What a list can be put in order by, by its name in the url. */
export type Sort = "best" | "used" | "value" | "rising" | "newest" | "name";

export const SORTS: Record<Sort, { label: string; sentence: string }> = {
  best: { label: "Best match", sentence: "The best match first." },
  used: { label: "Most used", sentence: "The most used first." },
  value: {
    label: "Most money kept",
    sentence: "Those that keep the most money first.",
  },
  rising: { label: "Rising", sentence: "The largest growth first." },
  newest: { label: "Newest", sentence: "The newest first." },
  name: { label: "Name", sentence: "From A to Z." },
};

/** Those that say nothing before the calls are counted. */
export const NEEDS_COUNTS: Sort[] = ["used", "rising", "newest"];

/** Calls in each of two weeks, because a few make a large percentage. */
export const ENOUGH_CALLS = 100;

/** The change on the week before, unless there were too few calls for one. */
function growthOf({ use }: ProjectEntry): number | undefined {
  const { calls = 0, callsBefore = 0 } = use ?? {};
  return Math.min(calls, callsBefore) < ENOUGH_CALLS
    ? undefined
    : calls / callsBefore - 1;
}

/** How little there is to see: nothing known yet, or nothing left. */
function emptinessOf({ calls = 0, project }: ProjectEntry): number {
  if (calls > 0) {
    return 0;
  }
  return project.isGone ? 2 : Number(project.addresses.length === 0);
}

function mostToSeeFirst(entries: ProjectEntry[]): ProjectEntry[] {
  return mostCalledFirst(entries).toSorted(
    (a, b) => emptinessOf(a) - emptinessOf(b),
  );
}

const NOT_KNOWN = -2; // below the largest fall there can be

/** Whatever makes two of them equal, the most called one goes first. */
export function inOrder(
  entries: ProjectEntry[],
  sort: Sort,
  /** how badly each one fits what is searched for, by its id */
  misfit: (id: string) => number = () => 0,
): ProjectEntry[] {
  if (sort === "name") {
    return entries.toSorted((a, b) => a.name.localeCompare(b.name));
  }
  if (sort === "value") {
    return mostToSeeFirst(entries).toSorted(
      ({ worth: a = 0n }, { worth: b = 0n }) => (a < b ? 1 : a > b ? -1 : 0),
    );
  }
  const amounts: Record<typeof sort, (entry: ProjectEntry) => number> = {
    best: ({ project }) => -misfit(project.id),
    used: ({ calls = 0 }) => calls,
    rising: (entry) => growthOf(entry) ?? NOT_KNOWN,
    newest: ({ use }) => Date.parse(use?.inUseSince ?? "") || 0,
  };
  const amountOf = amounts[sort];
  return mostToSeeFirst(entries).toSorted((a, b) => amountOf(b) - amountOf(a));
}

const RISE = 0.1;

/** Those that grew, the most first, as far as a week can tell. */
export function risingOf(entries: ProjectEntry[]): ProjectEntry[] {
  return inOrder(entries, "rising").filter(
    (entry) => (growthOf(entry) ?? 0) >= RISE,
  );
}

const DAY = 24 * 60 * 60_000;
export const NEW_DAYS = 90;

function isNew({ inUseSince = "" }: TotalUse, now: number): boolean {
  return now - Date.parse(inUseSince) < NEW_DAYS * DAY;
}

/** Those that nobody called before the last months, the most called first. */
export function newOf(entries: ProjectEntry[], now: number): ProjectEntry[] {
  return mostCalledFirst(
    entries.filter(({ use }) => use && use.calls > 0 && isNew(use, now)),
  );
}

/** When it was called for the first time, to the day if that is not long ago. */
export function sinceWhen(use: TotalUse, now: number): string | undefined {
  if (use.inUseSince === undefined) {
    return undefined;
  }
  const at = Date.parse(use.inUseSince);
  return `since ${isNew(use, now) ? formatDate(at) : formatMonth(at)}`;
}

/** The others of its group, those of the same kind first. */
export function similarTo(
  project: Project,
  entries: ProjectEntry[],
): ProjectEntry[] {
  const group = groupOf(project);
  const others = entries.filter(
    (entry) =>
      entry.project.id !== project.id && groupOf(entry.project) === group,
  );
  const isSameKind = (entry: ProjectEntry) =>
    Number(entry.project.kind === project.kind);
  return mostToSeeFirst(others).toSorted(
    (a, b) => isSameKind(b) - isSameKind(a),
  );
}
