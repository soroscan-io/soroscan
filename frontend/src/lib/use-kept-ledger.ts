import { useQuery } from "@tanstack/react-query";
import { archivedLedgerQuery } from "@/lib/archive-queries";
import { ACTIVE_NETWORK } from "@/lib/network";

/**
 * Keeps a ledger that was read from the archive as long as its page is open,
 * so that nothing a reader opens there has to load it again.
 */
export function useKeptLedger(sequence = 0) {
  useQuery({
    ...archivedLedgerQuery(ACTIVE_NETWORK, sequence),
    enabled: false,
  });
}
