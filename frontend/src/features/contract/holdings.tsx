import { useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { PartNotLoaded } from "@/components/explanation";
import { Identicon } from "@/components/identicon";
import { Panel } from "@/components/panel";
import { ShowMore } from "@/components/show-more";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { TitleBar, ValueBar } from "@/features/entity-shell";
import {
  AssetRow,
  From,
  HoldingRow,
  PICTURE_SIZE,
  Worth,
} from "@/features/holding";
import { useWorthOf } from "@/features/use-worth-of";
import { count } from "@/lib/flow/text";
import { formatAmount, formatDecimalDisplay } from "@/lib/format";
import type { AssetRef } from "@/lib/horizon/client";
import type { Holding } from "@/lib/holdings";
import { useLabels } from "@/lib/labels";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK, NETWORKS } from "@/lib/network";
import type { ContractHoldings } from "@/lib/queries";

const AT_FIRST = 10;
const LONGEST_FRACTION = 7; // as exact as the network is for its own assets

function amountOf({ amount, decimals = 0 }: Holding): string {
  const plain = formatAmount(String(amount), decimals).replaceAll(",", "");
  return formatDecimalDisplay(plain, LONGEST_FRACTION);
}

function HeldAsset({
  holder,
  holding,
  asset,
}: {
  holder: string;
  holding: Holding;
  asset: AssetRef;
}) {
  const { amount, isFrozen } = holding;
  const worth = useQuery(useWorthOf(holder)(asset, amount, !isFrozen));
  return (
    <AssetRow
      asset={asset}
      amount={amountOf(holding)}
      worth={hasMarket(ACTIVE_NETWORK) ? <Worth query={worth} /> : undefined}
      isFrozen={isFrozen}
    />
  );
}

/** Some of a token whose balances a contract with code of its own keeps. */
function HeldToken({ holding }: { holding: Holding }) {
  const { token, symbol, decimals } = holding;
  const isKnown = useLabels().names.has(token);
  return (
    <HoldingRow
      picture={
        <Identicon address={token} size={PICTURE_SIZE} className="rounded-sm" />
      }
      name={
        symbol === undefined ? (
          <span className="font-medium">Token without a name</span>
        ) : (
          <span>
            {/* anybody can give a token the name of another one */}
            {isKnown ? null : (
              <span className="text-muted-foreground">calls itself </span>
            )}
            <span className="font-medium">
              <UntrustedText value={symbol} maxLength={24} />
            </span>
          </span>
        )
      }
      amount={amountOf(holding)}
      origin={<From what="kept by" address={token} />}
    >
      {decimals === undefined ? (
        <p className="text-muted-foreground">
          in its smallest units, because it does not say how many make one
        </p>
      ) : null}
    </HoldingRow>
  );
}

/** Which tokens were looked at, because nobody can list all of them. */
function whatWasChecked(tokens: number): string {
  const known =
    NETWORKS[ACTIVE_NETWORK].labelUrls.length === 0
      ? "XLM and those that this contract names in its storage"
      : "XLM, those of known projects, and those that this contract names in its storage";
  return `The network has no list of what a contract holds, so only some tokens were looked for: ${known}, ${tokens} in all. It can hold others.`;
}

function Held({
  holder,
  holdings: { held, checked, hasList },
}: {
  holder: string;
  holdings: ContractHoldings;
}) {
  const [isWhole, setIsWhole] = useState(false);
  const shown = isWhole ? held : held.slice(0, AT_FIRST);
  return (
    <>
      {held.length === 0 ? (
        <p className="text-muted-foreground">
          {checked === 1
            ? "It holds no XLM. It can hold other tokens."
            : `It holds none of the ${count(checked, "token")} that were looked for. It can hold others.`}
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {shown.map((holding) =>
            holding.asset === undefined ? (
              <HeldToken key={holding.token} holding={holding} />
            ) : (
              <HeldAsset
                key={holding.token}
                holder={holder}
                holding={holding}
                asset={holding.asset}
              />
            ),
          )}
        </ul>
      )}
      {held.length > shown.length ? (
        <ShowMore onClick={() => setIsWhole(true)}>
          Show {held.length - shown.length} more
        </ShowMore>
      ) : null}
      {hasList ? null : (
        <p className="pt-3 text-muted-foreground">
          The list of known tokens could not be loaded, so some may be missing
          here.
        </p>
      )}
    </>
  );
}

function HoldingsSkeleton() {
  return [0, 1].map((row) => (
    <div key={row} className="flex items-center gap-3 py-3">
      <Skeleton className="size-8 rounded-full" />
      <ValueBar className="w-24" />
      <ValueBar className="ms-auto w-32" />
    </div>
  ));
}

/** Holds the place of what comes first, as long as nobody knows what that is. */
export function FirstPartSkeleton() {
  return (
    <Panel title={<TitleBar className="pe-32" />}>
      <HoldingsSkeleton />
    </Panel>
  );
}

/** The tokens that a contract is known to hold, with what they are worth. */
export function Holdings({
  contractId,
  query,
  isWaiting = false,
}: {
  contractId: string;
  query: UseQueryResult<ContractHoldings>;
  /** whether it is not known yet what goes above it */
  isWaiting?: boolean;
}) {
  return (
    <Panel
      title="What it holds"
      hint={query.data && whatWasChecked(query.data.checked)}
    >
      {query.isPending || isWaiting ? (
        <HoldingsSkeleton />
      ) : query.isError ? (
        <PartNotLoaded what="what it holds" query={query} />
      ) : (
        <Held holder={contractId} holdings={query.data} />
      )}
    </Panel>
  );
}
