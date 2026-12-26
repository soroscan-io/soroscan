import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { AssetIcon } from "@/components/asset-icon";
import { useFlowScene } from "@/features/account/flow/context";
import { Amount, FlowCard, Who } from "@/features/account/flow/parts";
import { PaymentsPopover } from "@/features/account/flow/payments-popover";
import type { Branch } from "@/features/account/flow/use-branches";
import { highlightAddress } from "@/lib/address-highlight";
import type { Party } from "@/lib/flow/parties";
import { codeOf, formatShare } from "@/lib/flow/text";
import { issuerOf } from "@/lib/flow/transfers";
import { formatAgo, truncateMiddle } from "@/lib/format";
import { kindOf } from "@/lib/labels";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

function TradeLine({
  verb,
  stroops,
  asset,
}: {
  verb: string;
  stroops: bigint;
  asset: string;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <AssetIcon code={codeOf(asset)} issuer={issuerOf(asset)} size={14} />
      <span className="truncate">
        {verb}{" "}
        <span className="font-medium">
          <Amount stroops={stroops} asset={asset} />
        </span>
      </span>
    </span>
  );
}

function Age({ party }: { party: Party }) {
  const now = useNow();
  const latest = party.transfers
    .map((transfer) => transfer.at)
    .reduce((a, b) => (a > b ? a : b));
  return <span>{formatAgo(latest, now)}</span>;
}

function Kind({ address }: { address: string }) {
  const { flow } = useFlowScene();
  const { names, reports } = flow.labels;
  const warning = reports.has(address)
    ? "Reported"
    : flow.lookAlikes.has(address)
      ? "Look-alike"
      : undefined;
  return warning === undefined ? (
    <span className="ms-auto">{kindOf(address, names.get(address))}</span>
  ) : (
    <span className="ms-auto font-medium text-destructive">{warning}</span>
  );
}

/** The account's own trade: what it gave, and what it holds from then on. */
function TradeBody({ branch, party }: { branch: Branch; party: Party }) {
  const followed = { stroops: party.total, asset: branch.asset };
  const other = { stroops: party.otherTotal, asset: party.asset };
  const [given, got] =
    branch.side === "out" ? [followed, other] : [other, followed];
  return (
    <>
      <TradeLine verb="Gave" {...given} />
      <TradeLine verb="got" {...got} />
    </>
  );
}

function PaymentBody({ branch, party }: { branch: Branch; party: Party }) {
  return (
    <>
      <Who address={party.address} />
      {party.transfers.length === 0 ? null : (
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate">
            <span className="font-medium">
              <Amount stroops={party.total} asset={branch.asset} />
            </span>
            {party.asset === branch.asset ? null : (
              <span className="text-muted-foreground">
                {" "}
                as <Amount stroops={party.otherTotal} asset={party.asset} />
              </span>
            )}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {formatShare(party.share)}
          </span>
        </span>
      )}
    </>
  );
}

/** Whom the money came from or went to; a press goes one hop further. */
export function PartyCard({
  branch,
  party,
  step,
}: {
  branch: Branch;
  party: Party;
  step?: number;
}) {
  const { flow, layout } = useFlowScene();
  const isOpen = step !== undefined;
  const isTrade = party.address === branch.address;
  const isLeftward = layout !== undefined && branch.side === "in";
  const who =
    flow.labels.names.get(party.address)?.name ?? truncateMiddle(party.address);
  const Arrow =
    layout === undefined
      ? ChevronDown
      : isLeftward
        ? ChevronLeft
        : ChevronRight;
  return (
    <FlowCard
      onMouseEnter={() => highlightAddress(party.address)}
      onMouseLeave={() => highlightAddress(null)}
      className={cn(
        "border bg-card py-2 transition-colors",
        isLeftward ? "ps-7" : "pe-7",
        isOpen ? "border-primary" : "hover:border-foreground/30",
      )}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-label={
          isTrade
            ? `Follow the ${codeOf(party.asset)} of this trade`
            : branch.side === "out"
              ? `Follow the money to ${who}`
              : `Follow the money back to ${who}`
        }
        onClick={() => flow.toggle(branch, party, step)}
        className="absolute inset-0 cursor-pointer rounded-[inherit] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      />
      <span className="pointer-events-none relative flex min-w-0 flex-col">
        {isTrade ? (
          <TradeBody branch={branch} party={party} />
        ) : (
          <PaymentBody branch={branch} party={party} />
        )}
        <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
          {party.transfers.length === 0 ? (
            "Not among the payments read here"
          ) : (
            <>
              <PaymentsPopover party={party} isTrade={isTrade} />
              <Age party={party} />
              {isTrade ? null : <Kind address={party.address} />}
            </>
          )}
        </span>
      </span>
      <Arrow
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 transition-transform",
          isLeftward ? "start-1.5" : "end-1.5",
          isOpen ? "text-foreground" : "text-muted-foreground",
          isOpen && layout === undefined && "rotate-180",
        )}
      />
    </FlowCard>
  );
}
