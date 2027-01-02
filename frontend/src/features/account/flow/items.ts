import type { Branch } from "@/features/account/flow/use-branches";
import type { Party } from "@/lib/flow/parties";
import { isBusy, isFromTable } from "@/lib/flow/reading";
import { START, type Step } from "@/lib/flow/trail";

/** One card of a branch. The map needs its height before it is drawn. */
export type Item = { id: string; height: number } & (
  | { kind: "party"; party: Party; step?: number }
  | { kind: "end" | "empty" | "error" | "busy" | "part" | "loading" }
  | { kind: "show-more"; hidden: number; all: number }
  | { kind: "rest"; count: number }
  | { kind: "read-more" }
);

export const PARTY_HEIGHT = 84;
const NOTE_HEIGHT = 84;
const NOTE_WITH_BUTTON_HEIGHT = 128;
const BUTTON_HEIGHT = 32;

/** How many more parties one press on "show more" adds. */
export const SHOW_MORE = 10;

// a link can open an account that is not among the payments read here
function notRead({ address, asset }: Step): Party {
  return { address, asset, total: 0n, otherTotal: 0n, share: 0, count: 0 };
}

/** The cards of a branch from top to bottom. */
export function itemsOf(branch: Branch, steps: Step[], fewest: number): Item[] {
  const id = (name: string) => `${branch.key}:${name}`;
  const note = (
    kind: "end" | "empty" | "error" | "busy" | "part",
    height: number,
  ): Item => ({ kind, id: id(kind), height });
  const { end, reading, parties, shown = fewest } = branch;

  if (end !== undefined) {
    const hasButton = end === "exchange" || end === "contract";
    return [note("end", hasButton ? NOTE_WITH_BUTTON_HEIGHT : NOTE_HEIGHT)];
  }
  if (branch.isError) {
    return [note("error", NOTE_WITH_BUTTON_HEIGHT)];
  }
  if (reading === undefined) {
    return Array.from({ length: 3 }, (_, i) => ({
      kind: "loading",
      id: id(`loading-${i}`),
      height: PARTY_HEIGHT,
    }));
  }

  const opened = steps.flatMap((step, index) =>
    step.parent === branch.parent && step.side === branch.side
      ? { step, index }
      : [],
  );
  const stepOf = ({ address, asset }: Party) =>
    opened.find(({ step }) => step.address === address && step.asset === asset)
      ?.index;
  const missing = opened
    .filter(
      ({ step }) =>
        !parties.some(
          (party) =>
            party.address === step.address && party.asset === step.asset,
        ),
    )
    .map(({ step }) => notRead(step));
  const visible = [
    ...parties.filter(
      (party, index) => index < shown || stepOf(party) !== undefined,
    ),
    ...missing,
  ];
  const hidden = parties.length + missing.length - visible.length;
  const rest = branch.partyCount - parties.length;
  const isStep = branch.parent !== START;

  const items: Item[] = visible.map((party) => ({
    kind: "party",
    id: id(`${party.address}/${party.asset}`),
    height: PARTY_HEIGHT,
    party,
    step: stepOf(party),
  }));
  if (visible.length === 0) {
    items.push(note("empty", NOTE_HEIGHT));
  } else if (isStep) {
    // pages of Horizon have a button for the rest instead
    if (isFromTable(reading) && reading.hasMore) {
      items.unshift(note("part", NOTE_HEIGHT));
    }
    if (isBusy(reading, branch.side)) {
      items.unshift(note("busy", NOTE_HEIGHT));
    }
  }
  if (hidden > 0) {
    items.push({
      kind: "show-more",
      id: id("show-more"),
      height: BUTTON_HEIGHT,
      hidden,
      all: hidden + rest,
    });
  } else if (rest > 0) {
    items.push({
      kind: "rest",
      id: id("rest"),
      height: NOTE_HEIGHT,
      count: rest,
    });
  }
  // the start account has this button above the map, for both of its sides
  if (isStep && !isFromTable(reading) && reading.hasMore) {
    items.push({
      kind: "read-more",
      id: id("read-more"),
      height: BUTTON_HEIGHT,
    });
  }
  return items;
}
