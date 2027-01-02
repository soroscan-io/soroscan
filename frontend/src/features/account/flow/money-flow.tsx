import { useState } from "react";
import { Check, Link2 } from "lucide-react";
import { AssetIcon } from "@/components/asset-icon";
import { PartNotLoaded } from "@/components/explanation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { FlowView } from "@/features/account/flow/flow-view";
import { useFlow, type Flow } from "@/features/account/flow/use-flow";
import { LookAlikeWarning } from "@/features/account/flow/warning";
import { WholeTrail } from "@/features/account/flow/whole-trail";
import { HORIZON_SPAN, IS_INDEXED } from "@/features/account/use-history-page";
import { TabLink } from "@/features/entity-shell";
import { MAX_PAGES } from "@/lib/flow/link";
import type { Payments } from "@/lib/flow/queries";
import { isFromTable, type Reading } from "@/lib/flow/reading";
import type { TableFlow } from "@/lib/flow/table";
import { codeOf, count, formatMinute } from "@/lib/flow/text";
import { issuerOf } from "@/lib/flow/transfers";
import { truncateMiddle } from "@/lib/format";
import { LABELS_REPO } from "@/lib/labels";
import { ACTIVE_NETWORK, NETWORKS } from "@/lib/network";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";

const FEWEST_ASSETS = 6;

const CHIP =
  "flex h-8 items-center gap-1.5 rounded-lg border px-2.5 transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

function AssetChips({ flow }: { flow: Flow }) {
  const [showAll, setShowAll] = useState(false);
  const all = [...new Set([...flow.assets, flow.asset])];
  const visible = all.filter(
    (asset, index) => showAll || index < FEWEST_ASSETS || asset === flow.asset,
  );
  const isAmbiguous = (code: string) =>
    all.filter((asset) => codeOf(asset) === code).length > 1;
  return (
    <div role="group" aria-label="Asset" className="flex flex-wrap gap-2">
      {visible.map((asset) => {
        const [code, issuer] = [codeOf(asset), issuerOf(asset)];
        const isChosen = asset === flow.asset;
        return (
          <button
            key={asset}
            type="button"
            aria-pressed={isChosen}
            onClick={() => flow.chooseAsset(asset)}
            className={cn(
              CHIP,
              isChosen
                ? "border-foreground/40 bg-muted"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <AssetIcon code={code} issuer={issuer} size={16} />
            <UntrustedText value={code} maxLength={12} />
            {issuer !== undefined && isAmbiguous(code) ? (
              <span className="font-mono text-xs text-muted-foreground">
                {truncateMiddle(issuer)}
              </span>
            ) : null}
          </button>
        );
      })}
      {visible.length < all.length ? (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className={cn(
            CHIP,
            "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          {all.length - visible.length} more
        </button>
      ) : null}
    </div>
  );
}

function CopyLinkButton() {
  const [isCopied, setIsCopied] = useState(false);
  const Icon = isCopied ? Check : Link2;
  return (
    <Button
      variant="outline"
      onClick={() =>
        void navigator.clipboard
          .writeText(window.location.href)
          .then(() => setIsCopied(true))
      }
    >
      <Icon aria-hidden="true" />
      <span aria-live="polite">{isCopied ? "Link copied" : "Copy link"}</span>
    </Button>
  );
}

function pagesText({ count: read, hasMore, last }: Payments): string {
  const back = formatMinute(last!.at);
  return hasMore
    ? `Based on the last ${count(read, "payment")}, back to ${back}.`
    : `Based on ${count(read, "payment")} in ${HORIZON_SPAN}, back to ${back}.`;
}

function tableText({ count: read, hasMore, last, since, until }: TableFlow) {
  const moves = count(read, "payment or trade", "payments and trades");
  const start = formatMinute(hasMore || since === undefined ? last!.at : since);
  return hasMore
    ? `Based on the last ${moves}, back to ${start}.`
    : `Based on all ${moves} from ${start} to ${formatMinute(until)}.`;
}

/** What the map is made of, and how to read further where that is not all. */
function ReadingLine({ flow }: { flow: Flow }) {
  const { data: reading, isPlaceholderData } = flow.start;
  if (reading?.last === undefined) {
    return null;
  }
  const canReadMore =
    !isFromTable(reading) && reading.hasMore && flow.pages < MAX_PAGES;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
      <p>{isFromTable(reading) ? tableText(reading) : pagesText(reading)}</p>
      {canReadMore ? (
        <Button
          variant="outline"
          disabled={isPlaceholderData}
          onClick={() => flow.readMore(flow.branches[0])}
        >
          {isPlaceholderData ? "Reading older payments" : "Read older payments"}
        </Button>
      ) : null}
      {flow.steps.length > 0 ? (
        <>
          <Button variant="outline" onClick={flow.startOver}>
            Start over
          </Button>
          <CopyLinkButton key={window.location.href} />
        </>
      ) : null}
    </div>
  );
}

function Intro() {
  return (
    <p className="text-muted-foreground">
      Who sent money to this account and who it paid. Select an account to see
      where the money went next, or where it had come from.
    </p>
  );
}

/** What a trail cannot say, and where the names in it come from. */
function Limits({ isAll, hasSteps }: { isAll: boolean; hasSteps: boolean }) {
  const hasNames = NETWORKS[ACTIVE_NETWORK].labelUrls.length > 0;
  return (
    <p className="max-w-[80ch] text-muted-foreground">
      A trail shows where the money could have gone, not proof: an account can
      mix it with money it already had.{" "}
      {hasSteps
        ? "After the first step, the cards add up everything that an account sent or got, other money too. "
        : null}
      {isAll
        ? "A claimable balance counts from the moment somebody claims it."
        : "Trades on the order book, claimable balances, and pool deposits are not payments, so the cards leave them out."}
      {hasNames ? (
        <>
          {" "}
          Names come from{" "}
          <a
            href={LABELS_REPO}
            target="_blank"
            rel="noreferrer"
            className="text-link transition-colors hover:text-link-hover"
          >
            Soroscan's own list
          </a>
          , which everybody can add to.
        </>
      ) : null}
    </p>
  );
}

function ChipsSkeleton() {
  return (
    <div className="flex gap-2">
      {["w-20", "w-24", "w-20"].map((width, index) => (
        <Skeleton key={index} className={cn("h-8 rounded-lg", width)} />
      ))}
    </div>
  );
}

function nothingText(reading: Reading): string {
  if (!isFromTable(reading)) {
    return `There is no money to follow: this account has no payments in ${HORIZON_SPAN}.`;
  }
  const { count: moves, since, until } = reading;
  if (moves > 0) {
    return "There is no money to follow: this account only moved tokens that contracts made themselves.";
  }
  const span = since === undefined ? "" : ` from ${formatMinute(since)}`;
  return `There is no money to follow: this account has no payments or trades${span} up to ${formatMinute(until)}.`;
}

/**
 * Where the money of an account came from and where it went, one hop after
 * another. It reads public payment records only, so it shows what could have
 * happened to the money and says where that stops.
 */
export function MoneyFlow({ address }: { address: string }) {
  const flow = useFlow(address);
  const isWide = useMediaQuery("(min-width: 1024px)");
  if (flow.start.isError) {
    return (
      <PartNotLoaded what="the payments of this account" query={flow.start} />
    );
  }
  if (flow.start.data !== undefined && flow.assets.length === 0) {
    return (
      <p className="text-muted-foreground">
        {nothingText(flow.start.data)}{" "}
        {IS_INDEXED ? <TabLink tab="history">Full history</TabLink> : null}
      </p>
    );
  }
  const isAll = flow.start.data !== undefined && isFromTable(flow.start.data);
  return (
    <div className="flex flex-col gap-5">
      <Intro />
      <LookAlikeWarning
        original={flow.lookAlikes.get(address)}
        className="rounded-lg bg-destructive/10 px-4 py-3 text-foreground"
      />
      {flow.start.data === undefined ? (
        <ChipsSkeleton />
      ) : (
        <AssetChips flow={flow} />
      )}
      <ReadingLine flow={flow} />
      <FlowView flow={flow} isWide={isWide} />
      {isAll ? <WholeTrail flow={flow} /> : null}
      <Limits isAll={isAll} hasSteps={flow.steps.length > 0} />
    </div>
  );
}
