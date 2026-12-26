import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import xlmIcon from "@/assets/xlm.svg";
import { isNativeAsset } from "@/lib/asset-meta";
import { assetIconUrl } from "@/lib/indexer/client";
import { useLabels } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { cn } from "@/lib/utils";

function hueOf(code: string) {
  let hash = 0;
  for (let i = 0; i < code.length; i++) {
    hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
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
 * issuer images so viewers never talk to issuer hosts themselves. No
 * logo, a failed load, or a network without the proxy keeps the chip.
 */
export function AssetLogo({
  code,
  issuer,
  size = 20,
  className,
}: AssetIconProps) {
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [failedSrc, setFailedSrc] = useState<string>();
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
  const src =
    issuer === undefined
      ? undefined
      : assetIconUrl(ACTIVE_NETWORK, code, issuer);
  return (
    <span
      className={cn("relative flex shrink-0", className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <span
        // the glyph lives in a pseudo-element so the letter never leaks
        // into the copyable text of a sentence the chip sits in
        data-glyph={code.slice(0, 1)}
        className={cn(
          "flex h-full w-full items-center justify-center rounded-full font-bold text-white transition-opacity before:content-[attr(data-glyph)]",
          loadedSrc === src && src !== undefined && "opacity-0",
        )}
        style={{
          // a glyph drawn inside the chip, so it scales with the chip
          // rather than sitting on the text scale
          fontSize: Math.round(size * 0.5),
          lineHeight: 1,
          background: `hsl(${hueOf(code)} 55% 45%)`,
        }}
      />
      {src !== undefined && failedSrc !== src ? (
        <img
          src={src}
          width={size}
          height={size}
          alt=""
          loading="lazy"
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrc(src)}
          className={cn(
            "absolute inset-0 h-full w-full rounded-full transition-opacity",
            loadedSrc === src ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}
    </span>
  );
}

/**
 * The logo of an asset next to its code, behind a warning when its issuer was
 * reported: the issuer picks the logo, and copying a known one is how a fake
 * token passes for the real one.
 */
export function AssetIcon(props: AssetIconProps) {
  const { reports } = useLabels();
  const isReported = props.issuer !== undefined && reports.has(props.issuer);
  return (
    <>
      {isReported ? (
        <>
          <TriangleAlert
            className="size-3.5 shrink-0 self-center text-destructive"
            aria-hidden="true"
          />
          <span className="sr-only">From a reported issuer: </span>
        </>
      ) : null}
      {/* codes are capitals, whose middle sits above that of the line */}
      <AssetLogo
        {...props}
        className={cn("-translate-y-px", props.className)}
      />
    </>
  );
}
