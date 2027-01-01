import { useMemo, useState } from "react";
import { LARGEST } from "@/features/figures/parts";
import { linesOf, type AmountLines } from "@/lib/amount-lines";
import { amountsOf, sharesOf, type Day, type Division } from "@/lib/value";

const DOLLAR = 10_000_000n;
const LEAST_HEIGHT = 40n; // percent; any lower and the parts lie on each other

/** A part of a total that has a color of its own, or all others together. */
export interface Part {
  /** the address of a token or a contract, and nothing for all others */
  key?: string;
  /** its place among the colors */
  slot: number;
  /** how many it stands for now */
  count: number;
}

/** What a total consists of on each of some days, in the order of now. */
export interface Divided {
  by?: Division;
  parts: Part[];
  /** in dollars, for each day one for every slot */
  amounts: bigint[][];
  /** the same for the drawing, with the total after them if it is divided */
  lines: AmountLines;
  /** the slots to draw, those with the most on all days together last */
  order: number[];
  /** whether the total is drawn with its parts */
  hasTotal: boolean;
  /** changes that, where the total leaves little height to the parts */
  onTotal?: (hasTotal: boolean) => void;
  /** how many it consists of now */
  count: number;
}

/** Divides some days, at least one, into the parts that are the largest now. */
export function useDivided(days: Day[], by?: Division): Divided {
  const [asked, setAsked] = useState<boolean>();
  return useMemo(() => {
    const now = days[days.length - 1];
    const shares = by === undefined ? [] : sharesOf(now.parts, by);
    const named = shares.slice(0, LARGEST).map(({ key }) => key);
    const rest = shares.slice(LARGEST);
    // as many for every division, so that one can turn into the other
    const room = Array.from({ length: LARGEST - named.length }, () => 0n);
    const amounts = days.map((day) => {
      if (by === undefined) {
        return [day.total];
      }
      const worths = amountsOf(day, by, named);
      return [...worths.slice(0, -1), ...room, ...worths.slice(-1)];
    });
    const hasRest =
      by !== undefined && amounts.some((day) => day[LARGEST] > 0n);
    // a single one that was never more than that can go by its own name
    const isLone =
      rest.length === 1 &&
      days.every(
        (day, index) =>
          amountsOf(day, by!, [rest[0].key])[0] === amounts[index][LARGEST],
      );
    const parts: Part[] = [
      ...named.map((key, slot) => ({ key, slot, count: 1 })),
      ...(hasRest
        ? [
            {
              key: isLone ? rest[0].key : undefined,
              slot: LARGEST,
              count: rest.length,
            },
          ]
        : []),
    ];
    const sumOf = (slot: number) =>
      amounts.reduce((sum, day) => sum + day[slot], 0n);
    const highest = amounts
      .flat()
      .reduce((most, usd) => (usd > most ? usd : most), 0n);
    const isLow =
      by !== undefined &&
      days.some(({ total }) => highest * 100n < total * LEAST_HEIGHT);
    const hasTotal = by !== undefined && (!isLow || (asked ?? false));
    return {
      by,
      parts,
      amounts,
      lines: linesOf(
        days.map(({ at, total }, index) => ({
          at,
          amounts: hasTotal ? [...amounts[index], total] : amounts[index],
          isApart: by !== undefined && !hasTotal,
        })),
        DOLLAR,
      ),
      order:
        by === undefined
          ? [0]
          : parts
              .map(({ slot }) => slot)
              .toSorted((a, b) => (sumOf(a) < sumOf(b) ? -1 : 1)),
      hasTotal,
      onTotal: isLow ? setAsked : undefined,
      count: shares.length,
    };
  }, [days, by, asked]);
}
