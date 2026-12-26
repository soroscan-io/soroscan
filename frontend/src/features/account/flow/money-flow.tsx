import { useState } from "react";
import { Check, Link2 } from "lucide-react";
import { AssetIcon } from "@/components/asset-icon";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { FlowView } from "@/features/account/flow/flow-view";
import { useFlow, type Flow } from "@/features/account/flow/use-flow";
import { LookAlikeWarning } from "@/features/account/flow/warning";
import { MAX_PAGES } from "@/lib/flow/link";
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
      size="sm"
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

/** How far the account's own payments were read, and how to read further. */
function ReadingLine({ flow }: { flow: Flow }) {
  const { data: payments, isPlaceholderData } = flow.start;
  if (payments?.last === undefined) {
    return null;
  }
  const read = count(payments.count, "payment");
  const back = formatMinute(payments.last.at);
  const canReadMore = payments.hasMore && flow.pages < MAX_PAGES;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
      <p>
        {payments.hasMore
          ? `Based on the last ${read}, back to ${back}.`
          : `Based on ${read}, all that the public history still has, back to ${back}.`}
      </p>
      {canReadMore ? (
        <Button
          variant="outline"
          size="sm"
          disabled={isPlaceholderData}
          onClick={() => flow.readMore(flow.branches[0])}
        >
          {isPlaceholderData ? "Reading older payments" : "Read older payments"}
        </Button>
      ) : null}
      {flow.steps.length > 0 ? (
        <>
          <Button variant="outline" size="sm" onClick={flow.startOver}>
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
function Limits() {
  const hasNames = NETWORKS[ACTIVE_NETWORK].labelUrls.length > 0;
  return (
    <p className="max-w-[80ch] text-muted-foreground">
      A trail shows where the money could have gone, not proof: an account can
      mix it with money it already had. Trades on the order book, claimable
      balances, and pool deposits are not payments, so they do not appear.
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

/** What stands here until the page knows that there is an account. */
export function MoneyFlowSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <Intro />
      <ChipsSkeleton />
    </div>
  );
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
      <p className="text-muted-foreground">
        Could not load this account's payments; the data providers are
        unreachable.
      </p>
    );
  }
  if (flow.start.data !== undefined && flow.assets.length === 0) {
    return (
      <p className="text-muted-foreground">
        There is no money to follow: the public history has no payments of this
        account.
      </p>
    );
  }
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
      <Limits />
    </div>
  );
}
