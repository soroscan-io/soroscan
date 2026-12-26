import {
  fetchFirstOperations,
  type OperationRecord,
} from "@/lib/horizon/client";
import { fetchArchivedOpening, type AccountOpening } from "@/lib/ledger-lake";
import type { NetworkId } from "@/lib/network";

const LEDGER_SHIFT = 32n;

/**
 * The ledger that opened an account. The network starts the sequence number
 * of a new account at its ledger shifted up by 32 bits, and each transaction
 * adds one. An account can also raise its number on purpose, so the answer
 * is where to look and not yet proof.
 */
export function openingLedger(sequence: string): number {
  return Number(BigInt(sequence) >> LEDGER_SHIFT);
}

function ledgerOf(operation: OperationRecord): number {
  return Number(BigInt(operation.id) >> LEDGER_SHIFT);
}

function openerIn(
  operation: OperationRecord,
  address: string,
): string | undefined {
  if (operation.type === "create_account") {
    return operation.account === address ? operation.funder : undefined;
  }
  // a contract that sends XLM to an unused address opens the account too
  return operation.asset_balance_changes?.find(
    (change) => change.asset_type === "native" && change.to === address,
  )?.from;
}

/**
 * When an account was opened and by whom. Horizon answers for the last year
 * or so with a small request; the archive knows the rest. Undefined when the
 * ledger the account names did not open it.
 */
export async function fetchAccountOpening(
  network: NetworkId,
  address: string,
  ledger: number,
  signal?: AbortSignal,
): Promise<AccountOpening | undefined> {
  const page = await fetchFirstOperations(network, address, signal);
  // the address can have had an earlier life, closed since
  const opening = page._embedded.records.filter(
    (operation) => ledgerOf(operation) === ledger,
  );
  const at = opening[0]?.created_at;
  if (at === undefined) {
    return fetchArchivedOpening(network, ledger, address, signal);
  }
  return {
    at,
    by: opening
      .map((operation) => openerIn(operation, address))
      .find((by) => by !== undefined),
  };
}
