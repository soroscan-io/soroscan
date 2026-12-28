import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import xlmIcon from "@/assets/xlm.svg";
import { Letter } from "@/components/letter";
import { isNativeAsset } from "@/lib/asset-meta";
import { assetIconUrl } from "@/lib/indexer/client";
import {
  markOf,
  projectOf,
  useLabels,
  warningOf,
  type Labels,
} from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { cn } from "@/lib/utils";

/** Where its picture can come from, the best one first. */
function picturesOf(labels: Labels, code: string, issuer?: string): string[] {
  if (issuer === undefined) {
    return [];
  }
  const project = projectOf(labels, issuer);
  const listed = project?.tokens.find(
    (token) => token.code === code && token.issuer === issuer,
  );
  return [
    listed?.logo,
    assetIconUrl(ACTIVE_NETWORK, code, issuer),
    listed && project?.logo,
  ].filter((picture) => picture !== undefined);
}

interface AssetIconProps {
  code: string;
  issuer?: string;
  size?: number;
  className?: string;
}

/**
 * The logo alone, for a place that says itself who issued the asset. XLM
 * ships its bundled logo. An issued asset starts as a deterministic
 * letter chip and upgrades in place once the soroscan icon proxy serves
 * the logo its issuer published over SEP-1; the proxy fetches and caches
 * issuer images so viewers never talk to issuer hosts themselves. An
 * issuer that published none can still be in the public list: then the token
 * wears the logo it has there, or that of its project. Without any the chip
 * stays.
 */
export function AssetLogo({
  code,
  issuer,
  size = 20,
  className,
}: AssetIconProps) {
  const labels = useLabels();
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [failedSrcs, setFailedSrcs] = useState<string[]>([]);
  if (isNativeAsset(code, issuer)) {
    return (
      <img
        src={xlmIcon}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        className={cn("shrink-0", className)}
      />
    );
  }
  const src = picturesOf(labels, code, issuer).find(
    (picture) => !failedSrcs.includes(picture),
  );
  return (
    <span
      className={cn("relative flex shrink-0", className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Letter
        name={code}
        size={size}
        className={cn(
          "rounded-full transition-opacity",
          loadedSrc === src && src !== undefined && "opacity-0",
        )}
      />
      {src !== undefined ? (
        <img
          src={src}
          width={size}
          height={size}
          alt=""
          loading="lazy"
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrcs((failed) => [...failed, src])}
          className={cn(
            "absolute inset-0 h-full w-full rounded-full object-contain transition-opacity",
            loadedSrc === src ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}
    </span>
  );
}

/**
 * The logo of an asset next to its code, behind a warning when there is one
 * about its issuer: the issuer picks the logo, and copying a known one is how
 * a fake token passes for the real one.
 */
export function AssetIcon(props: AssetIconProps) {
  const warning = warningOf(markOf(useLabels(), props.issuer ?? ""));
  return (
    <>
      {warning === undefined ? null : (
        <>
          <TriangleAlert
            className="size-3.5 shrink-0 self-center text-destructive"
            aria-hidden="true"
          />
          <span className="sr-only">
            From{" "}
            {warning === "Reported"
              ? "a reported issuer"
              : "an issuer not to use"}
            :{" "}
          </span>
        </>
      )}
      {/* codes are capitals, whose middle sits above that of the line */}
      <AssetLogo
        {...props}
        className={cn("-translate-y-px", props.className)}
      />
    </>
  );
}
