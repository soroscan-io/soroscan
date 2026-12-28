import { useState, type ReactNode } from "react";
import { AssetLogo } from "@/components/asset-icon";
import { Identicon } from "@/components/identicon";
import { Letter } from "@/components/letter";
import { Skeleton } from "@/components/ui/skeleton";
import type { Project } from "@/lib/labels";
import { cn } from "@/lib/utils";

// a logo fills its whole square, where a circle would cut off the corners
const SHAPE = "shrink-0 rounded-[22%]";

/**
 * Its logo, or else the icon of its main token, or else the face of its first
 * address, or else its first letter. Nothing comes from the website of the
 * project, which would learn who looks at it.
 */
export function ProjectPicture({
  project: {
    name,
    logo,
    tokens: [token],
    addresses: [address],
  },
  size,
  className,
  face,
}: {
  project: Project;
  size: number;
  className?: string;
  /** another drawing of that face */
  face?: ReactNode;
}) {
  const [failedLogo, setFailedLogo] = useState<string>();
  if (logo !== undefined && logo !== failedLogo) {
    return (
      <img
        src={logo}
        width={size}
        height={size}
        alt=""
        loading="lazy"
        onError={() => setFailedLogo(logo)}
        className={cn(SHAPE, className)}
      />
    );
  }
  if (token !== undefined) {
    return <AssetLogo {...token} size={size} className={className} />;
  }
  if (address === undefined) {
    return <Letter name={name} size={size} className={cn(SHAPE, className)} />;
  }
  return (
    face ?? <Identicon address={address} size={size} className={className} />
  );
}

/** Has the shape of a logo, because most projects have one. */
export function ProjectPictureSkeleton({ size }: { size: number }) {
  return <Skeleton className={SHAPE} style={{ width: size, height: size }} />;
}
