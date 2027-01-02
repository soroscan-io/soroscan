import type { ComponentProps, ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useFlowScene } from "@/features/account/flow/context";
import { SHOW_MORE, type Item } from "@/features/account/flow/items";
import { Amount, FlowCard, Who } from "@/features/account/flow/parts";
import { PartyCard } from "@/features/account/flow/party-card";
import type { Branch } from "@/features/account/flow/use-branches";
import { isFromTable } from "@/lib/flow/reading";
import { count, emptyText, endText, formatSpan } from "@/lib/flow/text";
import { START } from "@/lib/flow/trail";
import { appPath } from "@/lib/network";

/** The account the map starts from, with all that came in and went out. */
export function StartCard() {
  const { flow } = useFlowScene();
  const [incoming, outgoing] = flow.branches;
  return (
    <FlowCard className="border border-foreground/25 bg-muted/60 py-2">
      <Who address={incoming.address} />
      {[
        { label: "Received", branch: incoming },
        { label: "Sent", branch: outgoing },
      ].map(({ label, branch }) => (
        <span key={label} className="flex justify-between gap-2">
          <span className="text-muted-foreground">{label}</span>
          {branch.reading === undefined ? (
            <Skeleton className="h-3.5 w-24 self-center" />
          ) : (
            <Amount stroops={branch.total} asset={flow.asset} />
          )}
        </span>
      ))}
    </FlowCard>
  );
}

function Note({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <FlowCard className="gap-2 border border-dashed py-2">
      <p className="text-muted-foreground">{text}</p>
      {children ? <div>{children}</div> : null}
    </FlowCard>
  );
}

function busyText({ reading, ...branch }: Branch): string {
  const { first, last } = reading!;
  const read = isFromTable(reading!) ? branch.count : reading!.count;
  const span = Math.abs(
    Date.parse(first?.at ?? "") - Date.parse(last?.at ?? ""),
  );
  return `Busy account: ${count(read, "payment")} in ${formatSpan(span)}. This can be other people's money.`;
}

/** Whatever one item of a branch stands for. */
export function ItemCard({ branch, item }: { branch: Branch; item: Item }) {
  const { flow } = useFlowScene();
  switch (item.kind) {
    case "party":
      return <PartyCard branch={branch} party={item.party} step={item.step} />;
    case "loading":
      return (
        <FlowCard className="gap-2 border bg-card">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-3 w-24" />
        </FlowCard>
      );
    case "end":
      return (
        <Note text={endText(branch.end!, branch.side, branch.asset)}>
          {branch.end === "exchange" ? (
            <Button variant="outline" onClick={() => flow.followAnyway(branch)}>
              Follow anyway
            </Button>
          ) : branch.end === "contract" ? (
            <Button asChild variant="outline">
              <Link to={appPath(`/contract/${branch.address}`)}>
                Open the contract
              </Link>
            </Button>
          ) : null}
        </Note>
      );
    case "empty":
      return (
        <Note
          text={emptyText(
            branch.side,
            branch.asset,
            branch.parent === START,
            isFromTable(branch.reading!) ? branch.reading : undefined,
            branch.reading!.hasMore,
          )}
        />
      );
    case "part":
      return (
        <Note text="There were too many payments to add up all of them. These sums are only a part." />
      );
    case "busy":
      return <Note text={busyText(branch)} />;
    case "error":
      return (
        <Note text="Could not load these payments.">
          <Button variant="outline" onClick={branch.reload}>
            Try again
          </Button>
        </Note>
      );
    case "show-more":
      return (
        <MoreButton
          onClick={() =>
            flow.showParties(
              branch,
              branch.parties.length - item.hidden + SHOW_MORE,
            )
          }
        >
          {item.all > SHOW_MORE
            ? `Show ${Math.min(SHOW_MORE, item.hidden)} more of ${item.all.toLocaleString("en-US")}`
            : `Show ${item.hidden} more`}
        </MoreButton>
      );
    case "rest":
      return (
        <Note
          text={`${count(item.count, "other")} ${branch.side === "out" ? "got" : "sent"} less than these.`}
        />
      );
    case "read-more":
      return (
        <MoreButton
          disabled={branch.isReadingMore}
          onClick={() => flow.readMore(branch)}
        >
          {branch.isReadingMore
            ? "Reading more payments"
            : "Read more payments"}
        </MoreButton>
      );
  }
}

function MoreButton({ children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      className="font-normal text-muted-foreground"
      {...props}
    >
      <ChevronDown aria-hidden="true" />
      {children}
    </Button>
  );
}
