import { useRef } from "react";
import { Link } from "react-router";
import {
  DataCell,
  DataRow,
  DataTable,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import { Panel } from "@/components/panel";
import { When } from "@/components/when";
import type { LedgerRecord } from "@/lib/horizon/client";
import { appPath } from "@/lib/network";
import { useStill } from "@/lib/use-still";

const ROWS = 8;

const COLUMNS: Column[] = [
  { label: "Ledger" },
  { label: "Transactions", numeric: true },
  { label: "Failed", numeric: true },
  { label: "Age", numeric: true },
];

/** The newest ledgers, one below the other. */
export function LatestLedgers({
  ledgers: latest,
}: {
  /** newest first */
  ledgers: LedgerRecord[];
}) {
  const place = useRef<HTMLDivElement>(null);
  const ledgers = useStill(latest, place);
  return (
    <Panel
      title="Latest ledgers"
      hint="A ledger is what other networks call a block. The validators agree on each one together and are not paid for it, and the fees of its transactions are taken out of circulation."
    >
      <div ref={place}>
        {ledgers.length === 0 ? (
          <TableSkeleton columns={COLUMNS} rows={ROWS} />
        ) : (
          <DataTable columns={COLUMNS}>
            {ledgers.slice(0, ROWS).map((ledger) => {
              const failed = ledger.failed_transaction_count;
              const total = ledger.successful_transaction_count + failed;
              return (
                <DataRow key={ledger.sequence}>
                  <DataCell className="font-mono">
                    <Link
                      to={appPath(`/ledger/${ledger.sequence}`)}
                      className="text-link transition-colors hover:text-link-hover"
                    >
                      {ledger.sequence.toLocaleString("en-US")}
                    </Link>
                  </DataCell>
                  <DataCell numeric className="font-mono">
                    {total.toLocaleString("en-US")}
                  </DataCell>
                  <DataCell numeric className="font-mono text-muted-foreground">
                    {failed.toLocaleString("en-US")}
                  </DataCell>
                  <DataCell
                    numeric
                    className="whitespace-nowrap text-muted-foreground"
                  >
                    <When at={ledger.closed_at} />
                  </DataCell>
                </DataRow>
              );
            })}
          </DataTable>
        )}
      </div>
    </Panel>
  );
}
