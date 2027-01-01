import { isSearch, sortOf, type Choices } from "@/lib/project-choices";
import {
  inOrder,
  kept,
  NEEDS_COUNTS,
  type ProjectEntry,
} from "@/lib/project-order";
import type { Findings, ProjectSearch } from "@/lib/project-search";

/** What there is to show of a list for certain choices. */
interface Results {
  /** of all groups, in order */
  entries: ProjectEntry[];
  /** what each has to do with the text, where there is one */
  findings?: Findings;
  /** what was looked for in place of a text that nothing quite fits */
  corrected?: string;
}

/** The same choices where nobody can tell what projects keep. */
export function withoutWorth(choices: Choices): Choices {
  return { ...choices, sort: choices.sort === "value" ? "used" : choices.sort };
}

/** The same choices as far as they can be met without knowing any calls. */
export function withoutCounts(choices: Choices): Choices {
  return {
    ...choices,
    sort: NEEDS_COUNTS.includes(sortOf(choices)) ? "name" : choices.sort,
    filters: choices.filters.filter((filter) => filter !== "called"),
  };
}

export function resultsFor(
  choices: Choices,
  entries: ProjectEntry[],
  search: ProjectSearch,
): Results {
  const left = kept(entries, choices.filters);
  const sort = sortOf(choices);
  if (!isSearch(choices)) {
    return { entries: inOrder(left, sort) };
  }
  const typed = search.find(choices.text);
  const corrected = typed.isWhole ? undefined : search.correct(choices.text);
  const findings = corrected === undefined ? typed : search.find(corrected);
  const { hits } = findings;
  return {
    entries: inOrder(
      left.filter(({ project }) => hits.has(project.id)),
      sort,
      (id) => hits.get(id)!.misfit,
    ),
    findings,
    corrected,
  };
}
