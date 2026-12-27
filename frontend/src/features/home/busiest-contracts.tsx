import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Address } from "@/components/address";
import {
  DataCell,
  DataRow,
  DataTable,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { FunctionChip } from "@/components/op-tag";
import { Panel } from "@/components/panel";
import { When } from "@/components/when";
import { Brief } from "@/lib/brief";
import { chainNow } from "@/lib/clock";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { Paused } from "@/lib/paused";
import {
  busiestContractsQuery,
  refreshEvery,
  wasAskedLately,
} from "@/lib/queries";

const ROWS = 8;
const REFRESH = 5 * 60_000;
const LATE = 2 * 60 * 60_000; // an hour is counted once it is over

const COLUMNS: Column[] = [
  { label: "Contract" },
  { label: "Calls", numeric: true, tight: true },
];

/** The contracts most transactions call, from Soroscan's own index. */
export function BusiestContracts() {
  const isPaused = use(Paused);
  const busiest = useQuery({
    ...busiestContractsQuery(ACTIVE_NETWORK),
    enabled: !isPaused,
    refetchInterval: refreshEvery(REFRESH, false),
    refetchOnWindowFocus: true,
  });
  const { contracts, until } = busiest.data ?? {};
  const now = chainNow();
  const isLate =
    until !== undefined &&
    wasAskedLately(busiest, now) &&
    now - Date.parse(until) > LATE;
  return (
    <Panel
      title="Most used contracts"
      hint="The contracts that got the most calls from transactions, each with the function that was called the most. What one contract asks of another is not counted."
      action={
        <span className="text-muted-foreground">
          {isLate ? (
            <>
              24 hours up to <When at={until} />
            </>
          ) : (
            "in 24 hours"
          )}
        </span>
      }
    >
      {contracts === undefined ? (
        busiest.isError ? (
          <PartNotLoaded what="the most used contracts" query={busiest} />
        ) : (
          <TableSkeleton columns={COLUMNS} rows={ROWS} />
        )
      ) : contracts.length === 0 ? (
        <p className="text-muted-foreground">Nobody called a contract.</p>
      ) : (
        <Brief value>
          <DataTable columns={COLUMNS}>
            {contracts
              .slice(0, ROWS)
              .map(({ contract, calls, functionName }) => (
                <DataRow key={contract}>
                  {/* takes what the numbers leave */}
                  <DataCell className="w-full max-w-0">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Address value={contract} byName />
                      <FunctionChip name={functionName} />
                    </span>
                  </DataCell>
                  <DataCell numeric tight className="font-mono">
                    {calls.toLocaleString("en-US")}
                  </DataCell>
                </DataRow>
              ))}
          </DataTable>
        </Brief>
      )}
      <Link
        to={appPath("/contracts")}
        className="touchable mt-3 inline-block text-link transition-colors hover:text-link-hover"
      >
        See more contracts
      </Link>
    </Panel>
  );
}
