/** An arc of a ring, in parts of the whole way around. */
export interface Arc {
  start: number;
  length: number;
}

const FINE = 1_000_000n;

/** How amounts go around a ring, for the drawing alone. */
export function arcsOf(amounts: bigint[]): Arc[] {
  const total = amounts.reduce((sum, amount) => sum + amount, 0n) || 1n;
  let start = 0;
  return amounts.map((amount) => {
    const length = Number((amount * FINE) / total) / Number(FINE);
    const arc = { start, length };
    start += length;
    return arc;
  });
}

/** The arc at a place on the way around, as far as there is one. */
export function arcAt(arcs: Arc[], turn: number): number | undefined {
  const index = arcs.findIndex(
    ({ start, length }) => turn >= start && turn < start + length,
  );
  return index === -1 ? undefined : index;
}
