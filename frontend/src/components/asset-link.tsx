import { Link } from "react-router";
import { AssetIcon } from "@/components/asset-icon";
import { UntrustedText } from "@/components/untrusted-text";
import { Website } from "@/components/website";
import { assetKey, highlightAsset } from "@/lib/asset-highlight";
import { assetPath, isNativeAsset, useAssetMeta } from "@/lib/asset-meta";
import { truncateMiddle } from "@/lib/format";
import { useLabels } from "@/lib/labels";
import { cn } from "@/lib/utils";

const ORIGIN_CLASS = "text-xs text-muted-foreground";

/**
 * An asset named anywhere in the ui: icon, code, and where it comes from,
 * the whole thing linking to the asset page. Origin is the issuer's own
 * domain when it publishes one over SEP-1, and the truncated issuer
 * address otherwise, so a look-alike code always shows what backs it. The
 * domain of a reported issuer gets no mention.
 */
export function AssetLink({
  code,
  issuer,
  showDomain = true,
  bare = false,
  className,
}: {
  code: string;
  issuer?: string;
  showDomain?: boolean;
  /** leaves the logo out, where a large one already stands beside it */
  bare?: boolean;
  className?: string;
}) {
  // a credit asset whose record carries no issuer names no page to open
  if (!isNativeAsset(code, issuer) && issuer === undefined) {
    return (
      <span className={cn("flex min-w-0 items-center gap-1.5", className)}>
        {bare ? null : <AssetIcon code={code} issuer={issuer} />}
        <UntrustedText value={code} maxLength={12} />
      </span>
    );
  }
  const key = assetKey(code, issuer);
  return (
    // the literal spaces cost the flex layout nothing and keep the
    // mention reading as words when selected, copied, or matched
    <Link
      to={assetPath(code, issuer)}
      data-asset={key}
      onMouseEnter={() => highlightAsset(key)}
      onMouseLeave={() => highlightAsset(null)}
      className={cn("group/asset flex min-w-0 items-center gap-1.5", className)}
    >
      {bare ? null : <AssetIcon code={code} issuer={issuer} />}
      {/* a domain is never cut: its end is what tells whose it is */}
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        <span className="asset-code text-link transition-colors group-hover/asset:text-link-hover">
          <UntrustedText value={code} maxLength={12} />
        </span>
        {showDomain ? <AssetOrigin code={code} issuer={issuer} /> : null}
      </span>
    </Link>
  );
}

// the domain is issuer-authored text, which Website takes care of; the
// issuer address is a strkey from a fixed alphabet and renders as is
function AssetOrigin({ code, issuer }: { code: string; issuer?: string }) {
  const { reports } = useLabels();
  const domain = useAssetMeta(code, issuer)?.domain;
  if (issuer !== undefined && reports.has(issuer)) {
    return null; // the warning before the logo says it already
  }
  if (domain !== undefined) {
    return (
      <>
        {" "}
        <Website name={domain} maxLength={30} className={ORIGIN_CLASS} />
      </>
    );
  }
  if (issuer !== undefined) {
    return (
      <>
        {" "}
        <span className={cn(ORIGIN_CLASS, "font-mono")}>
          {truncateMiddle(issuer)}
        </span>
      </>
    );
  }
  return null;
}
