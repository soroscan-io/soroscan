import { fetchJsonWithFailover, UpstreamError } from "@/lib/failover";
import { NETWORKS, type NetworkId } from "@/lib/network";

/** What the public StellarExpert directory says about an address. */
export interface KnownName {
  name: string;
  domain?: string;
  /** for example "exchange", "issuer" or "malicious" */
  tags: string[];
}

export type Names = Record<string, KnownName>;

export const NAMES_PER_REQUEST = 50;

function namesFrom(records: unknown[]): Names {
  const names: Names = {};
  for (const record of records) {
    const { address, name, domain, tags } = (record ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof address === "string" && typeof name === "string") {
      names[address] = {
        name,
        domain: typeof domain === "string" ? domain : undefined,
        tags: Array.isArray(tags)
          ? tags.filter((tag): tag is string => typeof tag === "string")
          : [],
      };
    }
  }
  return names;
}

/** Looks up at most NAMES_PER_REQUEST addresses; unknown ones are left out. */
export async function fetchNames(
  network: NetworkId,
  addresses: string[],
  signal?: AbortSignal,
): Promise<Names> {
  const { directoryUrls } = NETWORKS[network];
  if (directoryUrls.length === 0 || addresses.length === 0) {
    return {};
  }
  const query = new URLSearchParams({ limit: String(NAMES_PER_REQUEST) });
  for (const address of addresses) {
    query.append("address[]", address);
  }
  const { ok, status, body } = await fetchJsonWithFailover<{
    _embedded?: { records?: unknown };
  }>(directoryUrls, `?${query}`, undefined, signal);
  const records = body._embedded?.records;
  if (!ok || !Array.isArray(records)) {
    throw new UpstreamError(`directory ${status}`, status);
  }
  return namesFrom(records);
}
