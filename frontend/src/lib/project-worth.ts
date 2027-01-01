import type { Value } from "@/lib/indexer/value";
import type { ProjectEntry } from "@/lib/project-order";
import { contractsOf } from "@/lib/projects";
import { historyOf } from "@/lib/value";

/**
 * The same projects with what the contracts of each keep, counted once. What a
 * contract keeps that is not on the list belongs to the one that names it.
 */
export function withWorth(
  entries: ProjectEntry[] | undefined,
  { at, parts }: Value,
): ProjectEntry[] | undefined {
  return entries?.map((entry) => {
    const contracts = new Set(contractsOf(entry.project));
    const own = parts.filter(
      ({ contract, of }) =>
        contracts.has(contract) || (of !== undefined && contracts.has(of)),
    );
    const [day] = historyOf([{ at, parts: own, unpriced: [] }]).days;
    return own.length === 0 || day.total === 0n
      ? entry
      : { ...entry, worth: day.total };
  });
}
