import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Project } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { entriesOf } from "@/lib/project-order";
import { contractsOf } from "@/lib/projects";
import { contractCountsQuery } from "@/lib/queries";

/** All projects with how much they were called within 7 days. */
export function useCounted(
  /** missing while they load */
  projects?: Project[],
) {
  const contracts = useMemo(
    () => (projects ?? []).flatMap(contractsOf),
    [projects],
  );
  // of all at once, so that no other tab or project has to wait for its own
  const query = useQuery(contractCountsQuery(ACTIVE_NETWORK, contracts));
  const entries = useMemo(
    () => projects && entriesOf(projects, query.data?.contracts),
    [projects, query.data],
  );
  return {
    entries,
    query,
    /** whether that is still on its way */
    isCounting:
      projects === undefined || (contracts.length > 0 && query.isPending),
    /** whether that could not be loaded, and never was */
    isUncounted: query.isError && query.data === undefined,
  };
}
