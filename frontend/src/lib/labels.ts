import { queryOptions, useQuery } from "@tanstack/react-query";
import { fetchJsonWithFailover, UpstreamError } from "@/lib/failover";
import { ACTIVE_NETWORK, NETWORKS, type NetworkId } from "@/lib/network";

/** Where everybody can suggest a name or report an address. */
export const LABELS_REPO = "https://github.com/soroscan-io/address-labels";

export interface KnownName {
  name: string;
  /** for example "exchange" or "issuer" */
  kind: string;
  /** the page that proves the name */
  source: string;
}

export interface Report {
  /** what happened, in a sentence or two */
  note: string;
  /** the page with the evidence */
  source: string;
}

/** Soroscan's public list of known names and reported addresses. */
export interface Labels {
  names: ReadonlyMap<string, KnownName>;
  reports: ReadonlyMap<string, Report>;
}

export const NO_LABELS: Labels = { names: new Map(), reports: new Map() };

function byAddress<Field extends string>(entries: unknown[], fields: Field[]) {
  const found = new Map<string, Record<Field | "source", string>>();
  for (const entry of entries) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const isComplete = ["address", "source", ...fields].every(
      (field) => typeof record[field] === "string",
    );
    // the source becomes a link, and a link can also run a script
    if (isComplete && String(record.source).startsWith("https://")) {
      const { address, ...rest } = record as Record<string, string>;
      found.set(address, rest as Record<Field | "source", string>);
    }
  }
  return found;
}

/** What stands behind an address, in one word, when that is known. */
export function kindOf(address: string, known?: KnownName): string | undefined {
  if (known !== undefined) {
    return known.kind.charAt(0).toUpperCase() + known.kind.slice(1);
  }
  return address.startsWith("C") ? "Contract" : undefined;
}

/** Reads the whole list, so nobody learns which addresses are looked up. */
export async function fetchLabels(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<Labels> {
  const { labelUrls } = NETWORKS[network];
  if (labelUrls.length === 0) {
    return NO_LABELS;
  }
  const { ok, status, body } = await fetchJsonWithFailover<{
    names?: unknown;
    reports?: unknown;
  }>(labelUrls, "/labels.json", undefined, signal);
  if (!ok || !Array.isArray(body.names) || !Array.isArray(body.reports)) {
    throw new UpstreamError(`labels ${status}`, status);
  }
  return {
    names: byAddress(body.names, ["name", "kind"]),
    reports: byAddress(body.reports, ["note"]),
  };
}

export function labelsQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "labels"],
    queryFn: ({ signal }) => fetchLabels(network, signal),
    staleTime: 60 * 60 * 1000,
  });
}

/** The list for the active network; empty until it has loaded. */
export function useLabels(): Labels {
  return useQuery(labelsQuery(ACTIVE_NETWORK)).data ?? NO_LABELS;
}
