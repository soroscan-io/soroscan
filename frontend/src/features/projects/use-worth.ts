import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { allValueQuery } from "@/lib/figure-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import type { ProjectEntry } from "@/lib/project-order";
import { withWorth } from "@/lib/project-worth";

/** The same projects with what their contracts keep in dollars. */
export function useWorth(entries?: ProjectEntry[]) {
  const query = useQuery(allValueQuery(ACTIVE_NETWORK));
  const newest = query.data?.at(-1);
  return {
    entries: useMemo(
      () => (newest === undefined ? entries : withWorth(entries, newest)),
      [entries, newest],
    ),
    isValuing: query.isLoading,
    /** whether nobody can tell it */
    isUnvalued: newest === undefined && !query.isLoading,
  };
}
