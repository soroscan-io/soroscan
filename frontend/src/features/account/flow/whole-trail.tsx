import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Address } from "@/components/address";
import {
  DataCell,
  DataRow,
  DataTable,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Amount } from "@/features/account/flow/parts";
import type { Flow } from "@/features/account/flow/use-flow";
import { shareOf } from "@/lib/flow/parties";
import { count, formatMinute, formatShare, movedText } from "@/lib/flow/text";
import {
  wholeTrailQuery,
  ownCard,
  type EndReason,
  type TrailStop,
  type WholeTrail as Trail,
} from "@/lib/flow/whole-trail";
import { ACTIVE_NETWORK } from "@/lib/network";

const FEWEST_STOPS = 10;

const COLUMNS: Column[] = [
  { label: "Last seen at" },
  { label: "Amount", numeric: true },
  { label: "Share", numeric: true, tight: true },
  { label: "What happened", below: true },
];

const REASONS: Record<Exclude<EndReason, "kept">, string> = {
  pooled: "Went into a contract, with the money of others",
  busy: "Reached an account with thousands of payments",
  exchange: "Reached an exchange, with the money of its customers",
  destroyed: "Destroyed",
  limit: "Went on, but the trail got too long",
};

function Stop({
  stop,
  whole,
  readUntil,
}: {
  stop: TrailStop;
  whole: bigint;
  readUntil: string;
}) {
  return (
    <DataRow>
      <DataCell className="stacked:grow stacked:basis-[40%]">
        {stop.address === undefined ? (
          "Nowhere"
        ) : (
          <Address value={stop.address} byName />
        )}
      </DataCell>
      <DataCell numeric>
        <Amount {...stop.money} />
      </DataCell>
      <DataCell numeric tight>
        <span className="tabular-nums">
          {formatShare(shareOf(stop.share, whole))}
        </span>
      </DataCell>
      <DataCell below className="text-muted-foreground">
        {stop.reason === "kept"
          ? `Not sent on by ${formatMinute(readUntil)}`
          : REASONS[stop.reason]}
      </DataCell>
    </DataRow>
  );
}

function Stops({ trail }: { trail: Trail }) {
  const [showAll, setShowAll] = useState(false);
  const { stops, stopCount, stroops, readUntil } = trail;
  const shown = showAll ? stops : stops.slice(0, FEWEST_STOPS);
  const isCut = showAll && stopCount > stops.length;
  return (
    <div className="flex flex-col items-start gap-3">
      <div className="w-full">
        <DataTable columns={COLUMNS} stacks>
          {shown.map((stop) => (
            <Stop
              key={`${stop.address}/${stop.money.asset}/${stop.reason}`}
              stop={stop}
              whole={stroops}
              readUntil={readUntil}
            />
          ))}
        </DataTable>
      </div>
      {shown.length < stops.length ? (
        <Button variant="outline" onClick={() => setShowAll(true)}>
          Show {stops.length - shown.length} more
        </Button>
      ) : null}
      {isCut ? (
        <p className="text-muted-foreground">
          These are the largest {stops.length} of {count(stopCount, "place")}.
        </p>
      ) : null}
    </div>
  );
}

function spanText({ count: payments, startedAt, endedAt }: Trail): string {
  const first = formatMinute(startedAt);
  return payments === 1
    ? `on ${first}`
    : `in ${count(payments, "payment")} from ${first} to ${formatMinute(endedAt)}`;
}

/**
 * Where the money that the account of the page sent to the first open card
 * may have gone, through every account it passed.
 */
export function WholeTrail({ flow }: { flow: Flow }) {
  const card = ownCard(flow.steps, flow.origin, flow.until);
  const query = useQuery(wholeTrailQuery(ACTIVE_NETWORK, card));
  const { data: trail } = query;
  if (card === undefined || (query.fetchStatus === "idle" && query.isPending)) {
    return null;
  }
  if (query.isError) {
    return <PartNotLoaded what="where the money may have gone" query={query} />;
  }
  if (trail === null) {
    return null;
  }
  return (
    <Panel title="Where it may have gone">
      {trail === undefined ? (
        <TableSkeleton columns={COLUMNS} rows={3} stacks />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="max-w-[80ch] text-muted-foreground">
            <Amount stroops={trail.stroops} asset={card.party.asset} /> reached{" "}
            <Address value={card.party.address} byName /> {spanText(trail)}.{" "}
            {movedText(
              trail.stepCount,
              trail.stops.every(({ reason }) => reason === "kept"),
              trail.readUntil,
            )}
          </p>
          <p className="max-w-[80ch] text-muted-foreground">
            This is one way to read it, not proof: at each account, the next
            payments and trades count as this money until it is used up. Money
            that waits in a claimable balance still counts as not sent on.
          </p>
          {trail.isComplete ? null : (
            <p className="max-w-[80ch]">
              There were too many payments to follow all of them, so this is
              only a part of it.
            </p>
          )}
          <Stops
            key={`${card.party.address}/${card.party.asset}`}
            trail={trail}
          />
        </div>
      )}
    </Panel>
  );
}
