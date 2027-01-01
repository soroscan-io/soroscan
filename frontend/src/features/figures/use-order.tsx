import { useState } from "react";
import type { Column } from "@/components/data-table";
import { OrderButton } from "@/components/order-button";
import { useGlide } from "@/lib/use-glide";

/** By what a table can be put in order; what is not known goes last. */
type Numbers<Row, Key extends string> = Record<
  Key,
  (row: Row) => bigint | undefined
>;

function compare(a: bigint | undefined, b: bigint | undefined): number {
  if (a === undefined || b === undefined) {
    return Number(a === undefined) - Number(b === undefined);
  }
  return a < b ? 1 : a > b ? -1 : 0;
}

/** Puts rows in the order that a reader picks, the largest first. */
export function useOrder<Row, Key extends string>(
  rows: Row[],
  /** without those that are not known of all rows, which put none in order */
  numbers: Partial<Numbers<Row, Key>>,
  first: NoInfer<Key>,
) {
  const [picked, setPicked] = useState(first);
  const { body, remember } = useGlide();
  const by = numbers[picked] === undefined ? first : picked;
  const sortWithin = <Part,>(parts: Part[], of: Partial<Numbers<Part, Key>>) =>
    parts.toSorted((a, b) => compare(of[by]?.(a), of[by]?.(b)));
  return {
    ordered: sortWithin(rows, numbers),
    /** for the table, whose rows move to their new places */
    body,
    /** the same for what each of the rows consists of */
    sortWithin,
    columnOf: (key: Key, label: string): Column => ({
      label,
      numeric: true,
      title: numbers[key] && (
        <OrderButton
          label={label}
          isUp={false}
          isPicked={by === key}
          isBefore
          onPick={() => {
            remember();
            setPicked(key);
          }}
        />
      ),
      sorted: by === key ? "descending" : undefined,
    }),
  };
}
