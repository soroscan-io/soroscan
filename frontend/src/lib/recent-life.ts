import type { LifeEvent } from "@/lib/indexer/client";
import { fetchArchivedLedger } from "@/lib/ledger-lake";
import type { NetworkId } from "@/lib/network";

/** The ledgers in which something can have happened that the index misses. */
export interface LifeGap {
  /** the ledger that wrote the contract last */
  lastWritten: number;
  /** the last one that the index has */
  indexedTo: number;
}

/** What happened to a contract in the ledgers that the index does not have. */
export interface RecentLife {
  /** the newest first; who only paid to keep it is not among them */
  events: LifeEvent[];
  /** whether nothing can be missing between them and the index */
  isWhole: boolean;
}

// each is a file of a few hundred KB, and few contracts need more than three
const MOST_LEDGERS = 6;

/**
 * Follows a contract back to where the index ends, or to where it was made. It
 * names the ledger that wrote it last, and that one names the one before.
 */
export async function fetchRecentLife(
  network: NetworkId,
  contractId: string,
  { lastWritten, indexedTo }: LifeGap,
  signal?: AbortSignal,
): Promise<RecentLife> {
  const events: LifeEvent[] = [];
  let ledger = lastWritten;
  for (let read = 0; ledger > indexedTo; read++) {
    if (read === MOST_LEDGERS) {
      return { events, isWhole: false };
    }
    const opened = await fetchArchivedLedger(network, ledger, signal);
    const { events: found, writtenBefore } = opened.lifeOf(contractId);
    events.push(...found);
    if (found.at(-1)?.what === "created") {
      break;
    }
    if (writtenBefore === undefined || writtenBefore >= ledger) {
      return { events, isWhole: false };
    }
    ledger = writtenBefore;
  }
  return { events, isWhole: true };
}
