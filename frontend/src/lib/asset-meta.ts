import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  fetchAssetMeta,
  indexerAvailable,
  type AssetMeta,
} from "@/lib/indexer/client";
import { ACTIVE_NETWORK, appPath, type NetworkId } from "@/lib/network";

// the native asset has no issuer account and no stellar.toml to resolve
const NATIVE_META = {
  name: "Stellar Lumens",
  description:
    "The native asset of the Stellar network, defined by the protocol itself.",
  domain: "stellar.org",
  icon: true,
};

export function isNativeAsset(code: string, issuer?: string): boolean {
  // an issued asset can also call itself XLM; only the issuerless one is real
  return code === "XLM" && issuer === undefined;
}

export function assetPath(code: string, issuer?: string): string {
  return appPath(
    issuer === undefined ? "/asset/XLM" : `/asset/${code}-${issuer}`,
  );
}

/** Null when the website of the issuer does not list the asset. */
export function assetMetaQuery(
  network: NetworkId,
  code: string,
  issuer: string,
) {
  return queryOptions({
    queryKey: ["asset-meta", network, code, issuer],
    queryFn: ({ signal }) => fetchAssetMeta(network, code, issuer, signal),
    staleTime: 60 * 60 * 1000, // the proxy itself re-resolves hourly at most
  });
}

/**
 * Issuer-published identity for an asset, from the soroscan proxy. The
 * native asset answers immediately; everything else resolves in the
 * background and pages render without it first.
 */
export function useAssetMeta(code: string, issuer?: string) {
  const { data } = useQuery({
    ...assetMetaQuery(ACTIVE_NETWORK, code, issuer ?? ""),
    enabled: issuer !== undefined && indexerAvailable(ACTIVE_NETWORK),
  });
  if (isNativeAsset(code, issuer)) {
    return NATIVE_META;
  }
  return data ?? undefined;
}

type Said = Pick<AssetMeta, "name" | "description">;

/** What its issuer calls it, unless that only repeats the code. */
export function assetName(code: string, said?: Said | null) {
  const name = said?.name;
  return name?.toUpperCase() === code.toUpperCase() ? undefined : name;
}

// the dot of a domain or of most abbreviations does not end a sentence
const SENTENCE = /^.*?[.!?](?=\s+[A-Z]|$)/s;

/** What it is, in as few words of its issuer as there are. */
export function whatItIs(code: string, said?: Said | null): string | undefined {
  const { description = "" } = said ?? {};
  const [sentence] = SENTENCE.exec(description) ?? [description];
  return assetName(code, said) || sentence || undefined;
}
