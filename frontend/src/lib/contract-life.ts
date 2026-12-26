const LEDGER_MS = 5000; // about the time between two ledgers

/**
 * How many milliseconds a contract is still kept ready, about; null once it
 * is archived, which providers also report as the ledger 0.
 */
export function contractLife(
  liveUntil: number,
  latestLedger: number,
): number | null {
  return liveUntil < latestLedger
    ? null
    : (liveUntil - latestLedger) * LEDGER_MS;
}
