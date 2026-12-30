/** A ledger, and when it closed in milliseconds. */
export interface ClosedLedger {
  sequence: number;
  closedAt: number;
}

const BISECT_EVERY = 3;

/**
 * Finds the last ledger that had closed at a moment, between one that had and
 * a later one that had not. Ledgers follow each other at a steady pace, so a
 * guess by the time in between is nearly right, and the next one from there
 * is right most of the time. Every third step halves what is left, so it also
 * ends soon where the pace changed.
 */
export async function lastLedgerAt(
  moment: number,
  closed: ClosedLedger,
  later: ClosedLedger,
  closeTimeOf: (sequence: number) => Promise<number>,
): Promise<number> {
  let [low, high] = [closed, later];
  for (let step = 1; high.sequence - low.sequence > 1; step++) {
    const share =
      step % BISECT_EVERY === 0
        ? 0.5
        : (moment - low.closedAt) / (high.closedAt - low.closedAt);
    const guess = Math.round(
      low.sequence + share * (high.sequence - low.sequence),
    );
    // at an end that is known already nothing would be learned
    const sequence = Math.min(
      Math.max(guess, low.sequence + 1),
      high.sequence - 1,
    );
    const closedAt = await closeTimeOf(sequence);
    if (closedAt <= moment) {
      low = { sequence, closedAt };
    } else {
      high = { sequence, closedAt };
    }
  }
  return low.sequence;
}
