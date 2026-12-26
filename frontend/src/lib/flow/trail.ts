import type { KnownName, Names } from "@/lib/directory";
import type { Party, Side } from "@/lib/flow/parties";
import { isAddress, issuerOf } from "@/lib/flow/transfers";

/** The account a trail starts from has no step of its own. */
export const START = -1;

/** An account that was opened to follow the money one hop further. */
export interface Step {
  /** the same as one hop before when the account traded its own money */
  address: string;
  side: Side;
  /** the step it was reached from, or START */
  parent: number;
  /**
   * The operation that moved the money here first, or away last. Only what
   * happened after it, or before it when looking back, can be that money.
   */
  since: string;
  /** what the money was when it was here */
  asset: string;
}

/** Where a trail starts: an account, and the asset followed from there. */
export interface Origin {
  address: string;
  asset: string;
}

export function openStep(
  steps: Step[],
  parent: number,
  side: Side,
  { address, asset, transfers }: Party,
): Step[] {
  const since = transfers
    .map((transfer) => BigInt(transfer.id))
    .reduce((a, b) => ((side === "out" ? b < a : b > a) ? b : a));
  return [...steps, { address, side, parent, since: since.toString(), asset }];
}

/** Drops steps together with everything that was reached through them. */
export function dropSteps(
  steps: Step[],
  isDropped: (step: Step, index: number) => boolean,
): Step[] {
  const moved = new Map([[START, START]]);
  const kept: Step[] = [];
  steps.forEach((step, index) => {
    const parent = moved.get(step.parent);
    if (parent !== undefined && !isDropped(step, index)) {
      moved.set(index, kept.length);
      kept.push({ ...step, parent });
    }
  });
  return kept;
}

/** Where the money was before and at a step, the step itself first. */
export function pathTo(steps: Step[], index: number, origin: Origin): Origin[] {
  const path: Origin[] = [];
  for (let i = index; i !== START; i = steps[i].parent) {
    path.push({ address: steps[i].address, asset: steps[i].asset });
  }
  return [...path, origin];
}

/** Why the money cannot be followed past an account. */
export type TrailEnd = "loop" | "issuer" | "contract" | "exchange";

export function endOf(
  steps: Step[],
  index: number,
  origin: Origin,
  name?: KnownName,
): TrailEnd | undefined {
  const { address, asset, parent } = steps[index];
  const [previous, ...earlier] = pathTo(steps, parent, origin);
  if (address === previous.address) {
    return undefined;
  }
  if (earlier.some((place) => place.address === address)) {
    return "loop";
  }
  if (address === issuerOf(asset)) {
    return "issuer";
  }
  if (address.startsWith("C")) {
    return "contract";
  }
  return name?.tags.some((tag) => tag === "exchange" || tag === "custodian")
    ? "exchange"
    : undefined;
}

const STEP =
  /^(\d{1,2})([io])([GC][A-Z2-7]{55})(\d{1,19})(?:_([A-Za-z0-9]{1,12}(?:-[A-Z2-7]{56})?))?$/;

const MAX_STEPS = 60;

/** Writes the steps for a link. An asset is named only where it changes. */
export function encodeSteps(steps: Step[], asset: string): string {
  return steps
    .map((step) => {
      const before = step.parent === START ? asset : steps[step.parent].asset;
      const changed = step.asset === before ? "" : `_${step.asset}`;
      const side = step.side === "in" ? "i" : "o";
      return `${step.parent + 1}${side}${step.address}${step.since}${changed}`;
    })
    .join(".");
}

/** Reads steps from a link; anything that does not add up reads as none. */
export function decodeSteps(text: string, asset: string): Step[] {
  const steps: Step[] = [];
  for (const part of text === "" ? [] : text.split(".").slice(0, MAX_STEPS)) {
    const match = STEP.exec(part);
    if (match === null || !isAddress(match[3])) {
      return [];
    }
    const parent = Number(match[1]) - 1;
    const side = match[2] === "i" ? "in" : "out";
    const from = steps[parent];
    if (parent !== START && from?.side !== side) {
      return [];
    }
    steps.push({
      address: match[3],
      side,
      parent,
      since: match[4],
      asset: match[5] ?? from?.asset ?? asset,
    });
  }
  return steps;
}

/** What is known about the accounts next to a step. */
export interface Reached {
  parties: Party[];
  names: Names;
  /** so many payments that the money of many people mixes here */
  isBusy: boolean;
}

const MAX_HOPS = 6;

// following a small part of the money says little about where it went
const FOLLOWED_SHARE = 0.05;

/**
 * Opens the account the most money went to, hop after hop, until the trail
 * ends, and hands over the trail each time it grew. Steps that were open on
 * this side before are dropped, the ones on the other side stay.
 */
export async function* followLargest(
  steps: Step[],
  origin: Origin,
  side: Side,
  reach: (steps: Step[], index: number) => Promise<Reached>,
): AsyncGenerator<Step[]> {
  let trail = dropSteps(steps, (step) => step.side === side);
  let index = START;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const { parties, names, isBusy } = await reach(trail, index);
    if (isBusy && index !== START) {
      return;
    }
    const path = pathTo(trail, index, origin);
    const isTrade = (party: Party) => party.address === path[0].address;
    const isNew = (party: Party) =>
      !path.some(
        ({ address, asset }) =>
          address === party.address &&
          (!isTrade(party) || asset === party.asset),
      );
    const large = parties.filter((party) => party.share >= FOLLOWED_SHARE);
    // money that only went back to where it was still shows that it did
    const next = large.find(isNew) ?? large.find((party) => !isTrade(party));
    if (next === undefined) {
      return;
    }
    trail = openStep(trail, index, side, next);
    index = trail.length - 1;
    yield trail;
    if (endOf(trail, index, origin, names[next.address]) !== undefined) {
      return;
    }
  }
}
