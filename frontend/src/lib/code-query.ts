import { queryOptions } from "@tanstack/react-query";

/**
 * Code that only some readers need, loaded once they ask for it. As a query
 * it is explained and asked for again like everything else that can fail.
 */
export function codeQuery<Module>(name: string, load: () => Promise<Module>) {
  return queryOptions({
    queryKey: ["code", name],
    queryFn: load,
    staleTime: Infinity,
  });
}
