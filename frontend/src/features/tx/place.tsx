import type { ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Link, Navigate } from "react-router";
import { Explanation, NotLoaded, TryAgain } from "@/components/explanation";
import { EntityShell } from "@/features/entity-shell";
import { placedTransactionQuery } from "@/lib/archive-queries";
import { count } from "@/lib/flow/text";
import type { HistoryEntry } from "@/lib/history";
import {
  isAbsence,
  NotFoundError,
  type LedgerRecord,
} from "@/lib/horizon/client";
import { placeText, type LedgerPlace } from "@/lib/ledger-place";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { transactionText } from "@/lib/page-texts";
import { UNKNOWN } from "@/lib/pixel-drawings";
import { ledgerQuery } from "@/lib/queries";
import { useSeo } from "@/lib/seo";

function LedgerLink({ sequence }: { sequence: number }) {
  return (
    <Link
      to={appPath(`/ledger/${sequence}`)}
      className="text-link transition-colors hover:text-link-hover"
    >
      {sequence.toLocaleString("en-US")}
    </Link>
  );
}

/** How many transactions a ledger has, or that nobody knows the ledger. */
function whatIsThere(ledger?: LedgerRecord): string {
  if (ledger === undefined) {
    return "That ledger is not in the records.";
  }
  const all =
    ledger.successful_transaction_count + ledger.failed_transaction_count;
  return all === 0
    ? "Nothing happened in that ledger."
    : `That ledger has only ${count(all, "transaction")}.`;
}

/** Says why there is nothing at a place, as far as its ledger tells. */
function NothingThere({
  where: { ledger: sequence, place },
  ledger,
  query,
}: {
  where: LedgerPlace;
  /** missing when nobody has it */
  ledger?: LedgerRecord;
  query: UseQueryResult<HistoryEntry>;
}) {
  const isThere =
    ledger !== undefined &&
    place <
      ledger.successful_transaction_count + ledger.failed_transaction_count;
  return isThere ? (
    <Explanation
      title="This transaction is not in the archive yet"
      next={<TryAgain query={query} />}
    >
      <p>
        It is in ledger <LedgerLink sequence={sequence} />, which the public
        archive that Soroscan reads does not have yet. It gets each one a little
        after it closed.
      </p>
    </Explanation>
  ) : (
    <Explanation title="There is no transaction at this place">
      <p>
        This link asks for transaction {(place + 1).toLocaleString("en-US")} of
        ledger <LedgerLink sequence={sequence} />. {whatIsThere(ledger)}
      </p>
    </Explanation>
  );
}

/**
 * A transaction that is only known by its place in a ledger. The archive
 * tells which one it is, and its page then takes the place of this one.
 */
export function PlacedTransaction({
  where,
  children,
}: {
  where: LedgerPlace;
  /** what to show until it is found */
  children: ReactNode;
}) {
  const entry = useQuery(placedTransactionQuery(ACTIVE_NETWORK, where));
  const isMissing = entry.error instanceof NotFoundError;
  const ledger = useQuery({
    ...ledgerQuery(ACTIVE_NETWORK, String(where.ledger)),
    enabled: isMissing,
  });
  useSeo({ ...transactionText(placeText(where)), noindex: true });

  if (entry.data !== undefined) {
    const path = `/tx/${entry.data.hash}?ledger=${where.ledger}`;
    return <Navigate to={appPath(path)} replace />;
  }
  if (entry.isPending || (isMissing && ledger.isPending)) {
    return children;
  }
  const isKnown = isMissing && (ledger.isSuccess || isAbsence(ledger.error));
  return (
    <EntityShell
      title="Transaction"
      art={UNKNOWN}
      identifier={
        <span className="font-mono text-muted-foreground">
          {placeText(where)}
        </span>
      }
    >
      {isKnown ? (
        <NothingThere where={where} ledger={ledger.data} query={entry} />
      ) : (
        <NotLoaded what="this transaction" query={isMissing ? ledger : entry} />
      )}
    </EntityShell>
  );
}
