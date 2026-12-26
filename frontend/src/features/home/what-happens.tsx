import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import {
  BriefRow,
  HistoryRowsSkeleton,
  HistoryTable,
} from "@/features/history-table";
import { KindBar } from "@/features/kind-bar";
import { useKinds } from "@/features/use-kinds";
import {
  byKind,
  mixOf,
  presentEntry,
  type PresentedEntry,
} from "@/lib/history";
import type { LedgerRecord } from "@/lib/horizon/client";
import { mostTellingOf } from "@/lib/live";
import { ACTIVE_NETWORK, appPath, NETWORKS } from "@/lib/network";
import {
  latestOperationsQuery,
  ledgerOperationsQuery,
  type LedgerActivity,
} from "@/lib/queries";
import { isInUse } from "@/lib/use-still";

const ROWS = 8;
const LEDGERS_APART = 6; // about half a minute

/** The ledger on show, and which one was the newest when it was picked. */
interface Pick {
  at: number;
  /** none when all of the latest ones are empty */
  sequence?: number;
}

/** What went on in one ledger, or last on a network where nothing goes on. */
function Activity({
  sequence,
  entries,
}: {
  sequence?: number;
  entries: LedgerActivity["entries"];
}) {
  const rows = useMemo(() => {
    const presented = entries.map(presentEntry);
    return sequence === undefined ? presented : byKind(presented);
  }, [entries, sequence]);
  const kinds = useKinds(rows);
  const picked = rows.filter(kinds.isPicked);
  let examples: PresentedEntry[];
  if (sequence === undefined) {
    examples = picked.slice(0, ROWS);
  } else {
    const through = picked.filter(({ failed }) => !failed);
    examples = mixOf(through.length > 0 ? through : picked, ROWS);
  }
  return (
    <div className="flex flex-col gap-4">
      <KindBar {...kinds} />
      <HistoryTable isBrief>
        {examples.map(({ entry }) => (
          <BriefRow key={entry.hash + entry.lastToken} entry={entry} />
        ))}
      </HistoryTable>
    </div>
  );
}

/**
 * Everything one of the latest ledgers did. The last few transactions alone
 * would mislead: a ledger applies its contract calls after all others, so
 * nothing else would ever be among them.
 */
export function WhatHappens({ ledgers }: { ledgers: LedgerRecord[] }) {
  const place = useRef<HTMLDivElement>(null);
  const newest = ledgers[0]?.sequence;
  const [pick, setPick] = useState<Pick>();
  // a single ledger came from the stream, and the ones before it follow
  if (pick === undefined && newest !== undefined && ledgers.length > 1) {
    setPick({ at: newest, sequence: mostTellingOf(ledgers) });
  }
  useEffect(() => {
    if (
      pick !== undefined &&
      newest !== undefined &&
      newest >= pick.at + LEDGERS_APART &&
      !isInUse(place.current)
    ) {
      setPick({ at: newest, sequence: mostTellingOf(ledgers) });
    }
  }, [ledgers, newest, pick]);

  const sequence = pick?.sequence;
  const ofLedger = useQuery({
    ...ledgerOperationsQuery(ACTIVE_NETWORK, String(sequence), false),
    enabled: sequence !== undefined,
  });
  const isQuiet = pick !== undefined && sequence === undefined;
  const ofNetwork = useQuery({
    ...latestOperationsQuery(ACTIVE_NETWORK),
    enabled: isQuiet,
  });
  const { refetch } = ofNetwork;
  useEffect(() => {
    if (isQuiet) {
      void refetch(); // each pick is a new look at the network
    }
  }, [pick, isQuiet, refetch]);
  const query = sequence === undefined ? ofNetwork : ofLedger;
  // the ledger before stays until the next one is here
  const [shown, setShown] = useState<{
    sequence?: number;
    activity: LedgerActivity;
  }>();
  if (query.data !== undefined && query.data !== shown?.activity) {
    setShown({ sequence, activity: query.data });
  }

  return (
    <div ref={place}>
      <Panel
        title={
          shown !== undefined && shown.sequence === undefined
            ? "What happened last"
            : "What is happening"
        }
        action={
          shown?.sequence === undefined ? null : (
            <Link
              to={appPath(`/ledger/${shown.sequence}`)}
              className="touchable text-link transition-colors hover:text-link-hover"
            >
              Ledger {shown.sequence.toLocaleString("en-US")}
            </Link>
          )
        }
      >
        {shown === undefined ? (
          query.isError ? (
            <PartNotLoaded what="the latest transactions" query={query} />
          ) : (
            <HistoryRowsSkeleton rows={ROWS} isBrief />
          )
        ) : shown.activity.entries.length === 0 ? (
          <p className="text-muted-foreground">
            Nothing has happened on {NETWORKS[ACTIVE_NETWORK].label} yet.
          </p>
        ) : (
          <Activity
            sequence={shown.sequence}
            entries={shown.activity.entries}
          />
        )}
      </Panel>
    </div>
  );
}
