import { expect, test } from "vitest";
import { lastLedgerAt } from "./ledger-search";

/** Looks a moment up in ledgers that closed at these times, and counts. */
async function look(
  moment: number,
  first: number,
  last: number,
  closeTimeOf: (sequence: number) => number,
) {
  const asked: number[] = [];
  const known = (sequence: number) => ({
    sequence,
    closedAt: closeTimeOf(sequence),
  });
  const found = await lastLedgerAt(
    moment,
    known(first),
    known(last),
    async (sequence) => {
      asked.push(sequence);
      return closeTimeOf(sequence);
    },
  );
  return { found, asked };
}

const DAY = 86_400_000;

test("a steady pace needs a handful of questions for a whole year", async () => {
  // between 5 and 6 seconds, in waves, like the real ones
  const closeTimeOf = (sequence: number) =>
    Math.floor(5_500 * sequence + 40_000_000 * Math.sin(sequence / 900_000));
  const [first, last] = [59_958_001, 66_239_999];
  const start = closeTimeOf(first);
  for (let day = 1; day < 390; day += 7) {
    const moment = start + day * DAY - 1;
    const { found, asked } = await look(moment, first, last, closeTimeOf);
    expect(closeTimeOf(found)).toBeLessThanOrEqual(moment);
    expect(closeTimeOf(found + 1)).toBeGreaterThan(moment);
    expect(asked.length).toBeLessThanOrEqual(12);
  }
});

test("a long halt of the network does not keep it from an end", async () => {
  const closeTimeOf = (sequence: number) =>
    sequence < 5_000 ? sequence : sequence + 900_000_000;
  for (const moment of [1, 4_998, 4_999, 5_000, 800_000_000]) {
    const { found, asked } = await look(moment, 1, 1_000_000, closeTimeOf);
    expect(found).toBe(Math.min(moment, 4_999));
    expect(asked.length).toBeLessThanOrEqual(60);
  }
});

test("a ledger that closed at that very moment counts", async () => {
  const closeTimeOf = (sequence: number) => sequence * 10;
  expect((await look(50, 1, 9, closeTimeOf)).found).toBe(5);
  expect((await look(49, 1, 9, closeTimeOf)).found).toBe(4);
});

test("nothing is asked when the two are neighbors", async () => {
  const { found, asked } = await look(15, 1, 2, (sequence) => sequence * 10);
  expect(found).toBe(1);
  expect(asked).toEqual([]);
});
