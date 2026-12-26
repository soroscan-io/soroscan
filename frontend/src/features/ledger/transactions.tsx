import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PartNotLoaded } from "@/components/explanation";
import { Message, Panel } from "@/components/panel";
import {
  HistoryRow,
  HistorySkeleton,
  HistoryTable,
  PagedPanel,
  Pager,
} from "@/features/history-table";
import { KindBar } from "@/features/kind-bar";
import { useKinds } from "@/features/use-kinds";
import { presentEntry } from "@/lib/history";
import { ACTIVE_NETWORK } from "@/lib/network";
import { ledgerOperationsQuery } from "@/lib/queries";

const PAGE_SIZE = 25;

/** Everything a ledger applied, at a glance and one by one. */
export function Transactions({ sequence }: { sequence: number }) {
  const top = useRef<HTMLDivElement>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const activity = useQuery(
    ledgerOperationsQuery(ACTIVE_NETWORK, String(sequence)),
  );
  const entries = activity.data?.entries;
  const rows = useMemo(() => (entries ?? []).map(presentEntry), [entries]);
  const kinds = useKinds(rows, { onPick: () => setPageIndex(0) });

  if (activity.isPending) {
    return <HistorySkeleton />;
  }
  if (activity.isError) {
    return (
      <PartNotLoaded what="the transactions of this ledger" query={activity} />
    );
  }
  if (rows.length === 0) {
    return (
      <Message>This ledger closed without applying any transactions.</Message>
    );
  }
  const picked = rows.filter(kinds.isPicked);
  const start = pageIndex * PAGE_SIZE;
  const shown = picked.slice(start, start + PAGE_SIZE);
  const hasMore = start + PAGE_SIZE < picked.length;
  return (
    <>
      <Panel title="What is in it">
        <KindBar {...kinds} />
        {activity.data.truncated ? (
          <p className="pt-3 text-muted-foreground">
            This ledger is so large that only the first{" "}
            {rows.length.toLocaleString("en-US")} transactions were read.
          </p>
        ) : null}
      </Panel>
      <PagedPanel ref={top}>
        <Pager
          // the whole list is in memory, so its pages are only counted
          pages={{
            depth: pageIndex,
            atStart: pageIndex === 0,
            next: () => setPageIndex(pageIndex + 1),
            back: () => setPageIndex(pageIndex - 1),
            reset: () => setPageIndex(0),
          }}
          records={shown.length}
          pageSize={PAGE_SIZE}
          lastToken={String(pageIndex)}
          more={hasMore}
          onMove={() => top.current?.scrollIntoView({ block: "start" })}
        />
        <div className="rows-in">
          <HistoryTable>
            {shown.map(({ entry }) => (
              <HistoryRow key={entry.hash} entry={entry} />
            ))}
          </HistoryTable>
        </div>
      </PagedPanel>
    </>
  );
}
