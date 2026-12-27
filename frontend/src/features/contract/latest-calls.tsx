import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { TabLink } from "@/features/entity-shell";
import {
  BriefRow,
  HistoryRowsSkeleton,
  HistoryTable,
} from "@/features/history-table";
import {
  LateNotice,
  MissingCalls,
  NoCalls,
} from "@/features/contract/call-index";
import { useLatestCalls } from "@/features/contract/use-latest-calls";
import { KindBar, KindBarSkeleton } from "@/features/kind-bar";
import { useKinds } from "@/features/use-kinds";
import type { PresentedEntry } from "@/lib/history";
import { indexerAvailable } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";

const NEWEST = 5;

const functionOf = ({ op }: PresentedEntry) => op.label;

/** What people use a contract for: at a glance, then the last few calls. */
export function LatestCalls({ contractId }: { contractId: string }) {
  const { calls, query } = useLatestCalls(contractId);
  const kinds = useKinds(calls, { nameOf: functionOf });
  if (!indexerAvailable(ACTIVE_NETWORK)) {
    return null;
  }
  return (
    <Panel
      title="What people call"
      action={
        calls.length === 0 ? null : (
          <TabLink tab="invocations">All calls</TabLink>
        )
      }
    >
      {query.isPending ? (
        <div className="flex flex-col gap-4">
          <KindBarSkeleton />
          <HistoryRowsSkeleton rows={NEWEST} isBrief isOneContract />
        </div>
      ) : query.isError ? (
        <PartNotLoaded what="the calls of this contract" query={query} />
      ) : (
        <div className="flex flex-col gap-4">
          <LateNotice status={query.data.indexStatus} />
          {calls.length === 0 ? (
            <NoCalls status={query.data.indexStatus} />
          ) : (
            <>
              <KindBar {...kinds} />
              <MissingCalls data={query.data} />
              <HistoryTable isBrief isOneContract>
                {calls
                  .filter(kinds.isPicked)
                  .slice(0, NEWEST)
                  .map(({ entry, op }) => (
                    <BriefRow
                      key={entry.hash}
                      entry={entry}
                      family={op.family}
                      isOneContract
                    />
                  ))}
              </HistoryTable>
            </>
          )}
        </div>
      )}
    </Panel>
  );
}
