import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { Address } from "@/components/address";
import { AssetLogo } from "@/components/asset-icon";
import { AssetLink } from "@/components/asset-link";
import { Skeleton } from "@/components/ui/skeleton";
import { formatWorth } from "@/lib/flow/text";
import type { AssetRef } from "@/lib/horizon/client";

/** How large the picture is in front of something that is held. */
export const PICTURE_SIZE = 32;

/** One thing that somebody holds: how much of what, and where it comes from. */
export function HoldingRow({
  picture,
  name,
  amount,
  origin,
  worth,
  children,
}: {
  picture: ReactNode;
  name: ReactNode;
  amount: string;
  origin: ReactNode;
  /** left out where there is nothing to say about that */
  worth?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 py-3 last:pb-0">
      {picture}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline justify-between gap-x-4">
          {name}
          <span className="ms-auto min-w-0 font-mono wrap-anywhere">
            {amount}
          </span>
        </p>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-muted-foreground">
          {origin}
          {worth === undefined ? null : (
            // as wide as any worth, so that it takes the same line before it
            // is known
            <span className="ms-auto min-h-[1lh] min-w-40 text-end">
              {worth}
            </span>
          )}
        </div>
        {children}
      </div>
    </li>
  );
}

/** Some of a token that an account issues, or of XLM. */
export function AssetRow({
  asset: { code, issuer },
  amount,
  worth,
  isFrozen,
  children,
}: {
  asset: AssetRef;
  amount: string;
  worth?: ReactNode;
  /** whether the issuer took away the right to send it */
  isFrozen: boolean;
  children?: ReactNode;
}) {
  return (
    <HoldingRow
      picture={<AssetLogo code={code} issuer={issuer} size={PICTURE_SIZE} />}
      name={
        <AssetLink
          code={code}
          issuer={issuer}
          showDomain={false}
          bare
          className="font-medium"
        />
      }
      amount={amount}
      origin={
        issuer === undefined ? (
          <span>Stellar's own coin</span>
        ) : (
          <From what="issued by" address={issuer} />
        )
      }
      worth={
        isFrozen ? (
          <span className="inline-flex items-center gap-1.5">
            <Lock className="size-3.5" aria-hidden="true" />
            frozen by its issuer
          </span>
        ) : (
          worth
        )
      }
    >
      {children}
    </HoldingRow>
  );
}

/** Who made a token, or keeps it; a phone has no room for more than that. */
export function From({ what, address }: { what: string; address: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-x-1.5">
      <span className="shrink-0 max-sm:sr-only">{what}</span>{" "}
      <Address value={address} />
    </span>
  );
}

export function Worth({
  query: { data, isPending },
}: {
  query: UseQueryResult<bigint | null>;
}) {
  if (isPending) {
    // in the line like a word, or the row would be higher until it is known
    return <Skeleton className="inline-block h-4 w-24 align-middle" />;
  }
  if (data === undefined) {
    return "price not loaded";
  }
  return data === null ? "no buyer" : formatWorth(data);
}
