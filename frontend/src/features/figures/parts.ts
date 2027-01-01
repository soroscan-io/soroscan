import type { Part } from "@/features/figures/use-divided";
import type { Tokens } from "@/features/figures/use-tokens";
import { count } from "@/lib/flow/text";
import { truncateMiddle } from "@/lib/format";
import type { Labels } from "@/lib/labels";
import type { OwnNames } from "@/lib/own-names";
import type { Division } from "@/lib/value";

/** How many parts of a whole have a color of their own. */
export const LARGEST = 5;

/** The colors of the parts, and of all others together. */
export const PART_COLORS = [
  { text: "text-part-1", stroke: "stroke-part-1", swatch: "bg-part-1" },
  { text: "text-part-2", stroke: "stroke-part-2", swatch: "bg-part-2" },
  { text: "text-part-3", stroke: "stroke-part-3", swatch: "bg-part-3" },
  { text: "text-part-4", stroke: "stroke-part-4", swatch: "bg-part-4" },
  { text: "text-part-5", stroke: "stroke-part-5", swatch: "bg-part-5" },
  {
    text: "text-muted-foreground/60",
    stroke: "stroke-muted-foreground/60",
    swatch: "bg-muted-foreground/60",
  },
];

/** The sum of all parts, which is none of them. */
export const TOTAL_COLOR = {
  text: "text-foreground",
  stroke: "stroke-foreground",
  swatch: "bg-foreground",
};

/** What is not divided looks like every other chart. */
export const WHOLE_COLOR = {
  text: "text-chart",
  stroke: "stroke-chart",
  swatch: "bg-chart",
};

/** All without a color of their own; there can be none of them now. */
export function othersText(others: Part, by: Division): string {
  return others.count === 0
    ? `Other ${by}s`
    : count(others.count, `other ${by}`);
}

/** What is known of the tokens and contracts that a total consists of. */
export interface Known {
  tokens: Tokens;
  names: Labels["names"];
}

/** What a part goes by, as plain text that nobody has checked. */
export function partText(
  key: string,
  by: Division,
  { tokens, names }: Known,
  own: OwnNames,
  pairs: ReadonlyMap<string, string>,
): string {
  const known =
    by === "token" ? tokens.data?.get(key)?.asset?.code : names.get(key)?.name;
  if (known !== undefined) {
    return known;
  }
  const address = truncateMiddle(key);
  if (by === "token") {
    return address;
  }
  const [pair, name] = [pairs.get(key), own.get(key)];
  if (pair !== undefined) {
    return `${pair} pool ${address}`;
  }
  return address + (name === undefined ? "" : ` calls itself ${name}`);
}
