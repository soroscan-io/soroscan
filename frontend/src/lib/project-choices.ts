import { FILTERS, SORTS, type Filter, type Sort } from "@/lib/project-order";
import { readId } from "@/lib/search";

const VIEWS = ["tiles", "list"] as const;

/** Tiles to look around in, and a list to compare. */
export type View = (typeof VIEWS)[number];

/** What somebody wants to see of the projects of a tab. */
export interface Choices {
  text: string;
  /** missing as long as nobody chose one */
  sort?: Sort;
  /** in the order of the menu, each once */
  filters: Filter[];
  view: View;
}

// a tab has a parameter of its own
const PARAM = { text: "q", sort: "sort", filter: "only", view: "view" };

/** What a search field takes, which is enough for a link to an address. */
export const LONGEST_TEXT = 200;

/** Whether there is something to look for. */
export function isSearch({ text }: Pick<Choices, "text">): boolean {
  return text.trim() !== "";
}

/** The order they stand in, also where nobody chose one. */
export function sortOf({ text, sort }: Pick<Choices, "text" | "sort">): Sort {
  const isBest = sort === undefined || sort === "best";
  // nothing fits no text best
  return isBest ? (isSearch({ text }) ? "best" : "used") : sort;
}

/** Whether nobody wants anything yet, so that a page can show some of all. */
export function isOpenMinded(choices: Choices): boolean {
  return (
    !isSearch(choices) &&
    sortOf(choices) === "used" &&
    choices.filters.length === 0
  );
}

/** The order they stand in, and what keeps others away. */
export function inWords({ text, sort, filters }: Choices): string {
  const { sentence } = SORTS[sortOf({ text, sort })];
  const kept = filters.map((filter) => FILTERS[filter].words);
  return kept.length === 0
    ? sentence
    : `${sentence} Only those ${new Intl.ListFormat("en-US").format(kept)}.`;
}

function isSort(value: string | null): value is Sort {
  return value !== null && Object.hasOwn(SORTS, value);
}

/** Whatever is mistyped in an address counts as not chosen. */
export function readChoices(params: URLSearchParams, usualView: View): Choices {
  const sort = params.get(PARAM.sort);
  const filters = params.getAll(PARAM.filter);
  const view = params.get(PARAM.view);
  return {
    text: (params.get(PARAM.text) ?? "").slice(0, LONGEST_TEXT),
    sort: isSort(sort) ? sort : undefined,
    filters: (Object.keys(FILTERS) as Filter[]).filter((filter) =>
      filters.includes(filter),
    ),
    view: VIEWS.find((one) => one === view) ?? usualView,
  };
}

const MOST_WORDS = 6;
const LONGEST_WORD = 40;

/**
 * Whether a text may stand in the address of a page, which is kept and passed
 * on. A key or a recovery phrase with a mistake in it looks like any other
 * text, only longer.
 */
function isFitToKeep(text: string): boolean {
  const words = text.trim().split(/\s+/);
  return (
    readId(text) !== undefined ||
    (words.length <= MOST_WORDS &&
      words.every((word) => word.length <= LONGEST_WORD))
  );
}

/** What of a text goes into the address. */
export function keptText(text: string): string {
  return isFitToKeep(text) ? text : "";
}

/** The same address with other choices, of which the usual ones are left out. */
export function writeChoices(
  params: URLSearchParams,
  { text, sort, filters, view }: Choices,
): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const name of Object.values(PARAM)) {
    next.delete(name);
  }
  const kept = { text: keptText(text) };
  if (isSearch(kept)) {
    next.set(PARAM.text, kept.text);
  }
  const chosen = sortOf({ ...kept, sort });
  if (chosen !== sortOf(kept)) {
    next.set(PARAM.sort, chosen);
  }
  for (const filter of filters) {
    next.append(PARAM.filter, filter);
  }
  if (view !== "tiles") {
    next.set(PARAM.view, view);
  }
  return next;
}

const KEY = "soroscan.projects-view";

/** How somebody looked at them the last time. */
export function loadView(): View {
  try {
    const saved = localStorage.getItem(KEY);
    return VIEWS.find((view) => view === saved) ?? "tiles";
  } catch {
    return "tiles";
  }
}

export function saveView(view: View) {
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // without storage it is asked for again the next time
  }
}
