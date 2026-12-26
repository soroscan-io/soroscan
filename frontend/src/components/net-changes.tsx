import { useState } from "react";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { ShowMore } from "@/components/show-more";
import {
  netBalanceChanges,
  type NetBalanceChange,
} from "@/lib/balance-changes";
import type { EffectRecord } from "@/lib/horizon/client";
import { isWellKnown } from "@/lib/market";
import { MAX_TX_EFFECTS } from "@/lib/queries";
import { cn } from "@/lib/utils";

/**
 * How much of one asset came in or went out. Only what came in is colored:
 * red is for what went wrong, and spending is no mistake. An issuer owns none
 * of its token: it makes what it pays, and what comes back is gone.
 */
export function Difference({
  change: { holder, assetCode: code, assetIssuer: issuer, amount },
  isOriginNamed = false,
  className,
}: {
  change: NetBalanceChange;
  /** the issuer stands next to it already */
  isOriginNamed?: boolean;
  className?: string;
}) {
  const isLess = amount.startsWith("-");
  const isIssuer = holder === issuer;
  return (
    <span
      className={cn(
        "inline-flex max-w-full flex-wrap items-center justify-end gap-x-1.5",
        className,
      )}
    >
      {isIssuer ? (
        <>
          <span className="text-muted-foreground">
            {isLess ? "issued" : "took back"}
          </span>{" "}
        </>
      ) : null}
      <span
        className={cn(
          "font-mono",
          isLess || isIssuer || "text-emerald-800 dark:text-emerald-400",
        )}
      >
        {isIssuer ? amount.replace("-", "") : isLess ? amount : `+${amount}`}
      </span>{" "}
      <AssetLink
        code={code}
        issuer={issuer}
        showDomain={
          !isOriginNamed && !isIssuer && !isWellKnown({ code, issuer })
        }
      />
    </span>
  );
}

/** One holder's total for one asset: who, how much, and which way it went. */
export function NetChangeLine({ change }: { change: NetBalanceChange }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Address value={change.holder} />
      <Difference change={change} isOriginNamed className="justify-start" />
      {change.assetIssuer && change.assetIssuer !== change.holder ? (
        <span className="flex items-center gap-1.5 text-muted-foreground">
          issued by
          <Address value={change.assetIssuer} />
        </span>
      ) : null}
    </span>
  );
}

const AT_FIRST = 8;

/**
 * What a transaction left behind for everyone it touched, settled from its
 * effects. Horizon keeps effects for good, so this answers what moved even
 * for a transaction whose execution meta has aged out of RPC retention.
 */
export function NetChanges({
  effects,
  isCall,
}: {
  effects: EffectRecord[];
  /** a contract ran, or may have, and it can keep balances without effects */
  isCall: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const holders = new Map<string, NetBalanceChange[]>();
  for (const change of netBalanceChanges(effects)) {
    holders.set(change.holder, [...(holders.get(change.holder) ?? []), change]);
  }
  const note =
    effects.length < MAX_TX_EFFECTS ? null : (
      <p className="pb-2.5 text-muted-foreground">
        This transaction is very long. Only its first{" "}
        {MAX_TX_EFFECTS.toLocaleString("en-US")} effects are counted here.
      </p>
    );
  if (holders.size === 0) {
    return (
      note ?? (
        <p className="text-muted-foreground">
          {isCall
            ? "No XLM and no issued token changed hands, apart from the fee. A token that only a contract keeps count of would not show here."
            : "No balance changed, apart from the fee."}
        </p>
      )
    );
  }
  return (
    <>
      {note}
      <ul className="divide-y divide-border/60">
        {[...holders]
          .slice(0, isOpen ? undefined : AT_FIRST)
          .map(([holder, changes]) => (
            <li
              key={holder}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0"
            >
              <Address value={holder} />
              <ul className="ms-auto flex flex-col items-end gap-1">
                {changes.map((change) => (
                  <li key={`${change.assetCode}-${change.assetIssuer}`}>
                    <Difference change={change} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
      </ul>
      {holders.size > AT_FIRST && !isOpen ? (
        <ShowMore onClick={() => setIsOpen(true)}>
          Show all {holders.size} addresses
        </ShowMore>
      ) : null}
    </>
  );
}
