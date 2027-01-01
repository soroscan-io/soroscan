import { useDeferredValue, useMemo } from "react";
import { useCounted } from "@/features/projects/use-counted";
import { useWorth } from "@/features/projects/use-worth";
import type { Labels, Project } from "@/lib/labels";
import { isOpenMinded, sortOf, type Choices } from "@/lib/project-choices";
import type { Filter, ProjectEntry } from "@/lib/project-order";
import { resultsFor, withoutCounts, withoutWorth } from "@/lib/project-results";
import { searchIn, type Findings } from "@/lib/project-search";

/** Whether the order or a filter depends on how often they are called. */
function needsCounts(choices: Choices): boolean {
  return (
    !["name", "value"].includes(sortOf(choices)) ||
    choices.filters.includes("called")
  );
}

export interface Found extends ReturnType<typeof useCounted> {
  /** whether what they keep is still on its way */
  isValuing: boolean;
  /** whether nobody can tell what they keep */
  isUnvalued: boolean;
  /** what somebody chose, as far as it can be met */
  choices: Choices;
  /** what is looked for, which can be behind what is typed */
  text: string;
  findings?: Findings;
  /** what is looked for in its place, because nothing fits it */
  corrected?: string;
  /** missing while they load, or while a filter needs calls nobody knows */
  left?: ProjectEntry[];
  /** the same ones, also missing while their order waits for the calls */
  ordered?: ProjectEntry[];
  /** those that other choices would leave, missing for the same reasons */
  leftWith: (change: Partial<Choices>) => ProjectEntry[] | undefined;
  /** whether nobody chose anything yet, also where it could not be met */
  isUndecided: boolean;
}

/** What is left of all projects for what somebody chose. */
export function useFound(
  chosen: Choices,
  names: Labels["names"],
  /** missing while they load */
  projects?: Project[],
): Found {
  const counted = useCounted(projects);
  const { isCounting, isUncounted } = counted;
  const { entries, isValuing, isUnvalued } = useWorth(counted.entries);
  const known = isUnvalued ? withoutWorth(chosen) : chosen;
  const choices = isUncounted ? withoutCounts(known) : known;
  const { sort, filters, view } = choices;
  const search = useMemo(
    () => searchIn(projects ?? [], names),
    [projects, names],
  );
  // a key shows at once, also where the projects take longer
  const text = useDeferredValue(choices.text);
  const results = useMemo(
    () => entries && resultsFor({ text, sort, filters, view }, entries, search),
    [text, sort, filters, view, entries, search],
  );
  const canApply = (wanted: Filter[]) =>
    !wanted.includes("called") || !(isCounting || isUncounted);
  return {
    ...counted,
    entries,
    isValuing,
    isUnvalued,
    choices,
    text,
    findings: results?.findings,
    corrected: results?.corrected,
    left: canApply(filters) ? results?.entries : undefined,
    ordered:
      (isCounting && needsCounts(choices)) || (isValuing && sort === "value")
        ? undefined
        : results?.entries,
    leftWith: (change) => {
      const wanted = { ...choices, ...change };
      return entries && canApply(wanted.filters)
        ? resultsFor(wanted, entries, search).entries
        : undefined;
    },
    isUndecided: isOpenMinded({ ...chosen, text }),
  };
}
