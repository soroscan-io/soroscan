/** Which transaction of which ledger, for one whose hash is not known. */
export interface LedgerPlace {
  ledger: number;
  /** in the order in which the ledger applied them, from 0 */
  place: number;
}

const SHAPE = /^([1-9]\d{0,9})-(0|[1-9]\d{0,6})$/;
const LAST_LEDGER = 0xffffffff;

// Horizon numbers an operation by its ledger, by the place of its transaction
// from 1, and by its own place in there from 1. A transaction itself and the
// start of a ledger have 0 in the places below them
const LEDGER_BITS = 32n;
const STEP_BITS = 12n;
const PLACES = 1n << (LEDGER_BITS - STEP_BITS);

/** As it stands in an address, for example "38115806-122". */
export function placeText({ ledger, place }: LedgerPlace): string {
  return `${ledger}-${place}`;
}

export function readPlace(text: string): LedgerPlace | undefined {
  const [ledger, place] = (SHAPE.exec(text) ?? []).slice(1).map(Number);
  return ledger <= LAST_LEDGER && place < PLACES
    ? { ledger, place }
    : undefined;
}

export function isOlder(a: LedgerPlace, b: LedgerPlace): boolean {
  return a.ledger < b.ledger || (a.ledger === b.ledger && a.place < b.place);
}

/** Whether Horizon can have given this number, which is too large for one. */
export function isToken(text: string): boolean {
  return /^\d{1,19}$/.test(text);
}

/** The number of a transaction, below which everything is older. */
export function tokenOfPlace({ ledger, place }: LedgerPlace): string {
  const steps = BigInt(place + 1) << STEP_BITS;
  return String((BigInt(ledger) << LEDGER_BITS) + steps);
}

/** The number at which a ledger starts, above all that is older. */
export function ledgerToken(ledger: number): string {
  return String(BigInt(ledger) << LEDGER_BITS);
}

/** The place below which everything is older than what has this number. */
export function placeOfToken(token: string): LedgerPlace {
  const id = BigInt(token);
  const count = (id >> STEP_BITS) % PLACES;
  return {
    ledger: Number(id >> LEDGER_BITS),
    place: count === 0n ? 0 : Number(count - 1n),
  };
}
