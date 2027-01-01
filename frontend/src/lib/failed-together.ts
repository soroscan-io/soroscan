import type { UseQueryResult } from "@tanstack/react-query";

/** Those of some queries that failed, as if they were a single one. */
export function failedTogether(queries: UseQueryResult<unknown>[]) {
  const lost = queries.filter(({ isError }) => isError);
  return lost.length === 0
    ? undefined
    : {
        error: lost[0].error,
        isFetching: lost.some(({ isFetching }) => isFetching),
        refetch: () => Promise.all(lost.map(({ refetch }) => refetch())),
      };
}
