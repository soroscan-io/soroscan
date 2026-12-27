import { useQuery } from "@tanstack/react-query";
import { useAssetMeta } from "@/lib/asset-meta";
import type { AssetRef } from "@/lib/horizon/client";
import { reportOfWebsite, useLabels, type ReportedWebsite } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { accountQuery } from "@/lib/queries";

/**
 * The website of a token when it was reported: the one its issuer names, or
 * the one that lists the token, which stays known when the issuer is gone.
 */
export function useReportedWebsite({
  code,
  issuer,
}: Required<AssetRef>): ReportedWebsite | undefined {
  const labels = useLabels();
  const { data: account } = useQuery(accountQuery(ACTIVE_NETWORK, issuer));
  const meta = useAssetMeta(code, issuer);
  return (
    reportOfWebsite(labels, account?.home_domain ?? "") ??
    reportOfWebsite(labels, meta?.domain ?? "")
  );
}
