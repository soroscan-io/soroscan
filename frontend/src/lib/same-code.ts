import {
  ASSETS_PAGE,
  fetchAssetStats,
  type AssetStatRecord,
} from "@/lib/horizon/client";
import type { NetworkId } from "@/lib/network";

// addresses that cut all issuers into eight parts, in the order Horizon
// sorts them: that of the text, in which digits come before letters
const CUTS = [
  "GAK22222222222222222222222222222222222222222222222222AV2",
  "GB222222222222222222222222222222222222222222222222223XQA",
  "GBK222222222222222222222222222222222222222222222222225MZ",
  "GC222222222222222222222222222222222222222222222222222R3F",
  "GCK222222222222222222222222222222222222222222222222233H4",
  "GD222222222222222222222222222222222222222222222222222MCG",
  "GDK22222222222222222222222222222222222222222222222223G67",
];
const LAST = "H"; // every issuer starts with G

/** The accounts that hold an asset, or at least agreed to. */
export function holdersOf({ accounts }: AssetStatRecord): number {
  return (
    (accounts?.authorized ?? 0) +
    (accounts?.authorized_to_maintain_liabilities ?? 0) +
    (accounts?.unauthorized ?? 0)
  );
}

export function mostHeldFirst(assets: AssetStatRecord[]): AssetStatRecord[] {
  return assets.toSorted((a, b) => holdersOf(b) - holdersOf(a));
}

/**
 * Every asset with this code, whoever issues it, most held first. Anybody
 * can issue a "USDC", and for a known code there are hundreds. Horizon lists
 * them only one page after another, so the parts are walked side by side.
 */
export async function fetchSameCode(
  network: NetworkId,
  code: string,
  signal?: AbortSignal,
): Promise<AssetStatRecord[]> {
  const kind = code.length > 4 ? "credit_alphanum12" : "credit_alphanum4";
  const parts = await Promise.all(
    [undefined, ...CUTS].map(async (start, part) => {
      const end = CUTS[part] ?? LAST;
      const found: AssetStatRecord[] = [];
      let last = start;
      for (;;) {
        const page = await fetchAssetStats(
          network,
          {
            asset_code: code,
            ...(last === undefined
              ? {}
              : { cursor: `${code}_${last}_${kind}` }),
          },
          signal,
          "low",
        );
        found.push(...page.filter(({ asset_issuer }) => asset_issuer < end));
        last = page.at(-1)?.asset_issuer;
        // ends because each page starts after the last issuer of the one before
        if (page.length < ASSETS_PAGE || last === undefined || last >= end) {
          return found;
        }
      }
    }),
  );
  return mostHeldFirst(parts.flat());
}
