import { queryOptions } from "@tanstack/react-query";
import {
  assetsOf,
  flowedOf,
  NOTHING_FLOWED,
  partiesOf,
  type Flowed,
  type Side,
} from "@/lib/flow/parties";
import {
  isBusy as isPageBusy,
  paymentsQuery,
  type PaymentRange,
  type Payments,
} from "@/lib/flow/queries";
import {
  covers,
  fetchFlow,
  hasTable,
  isTableUp,
  type Past,
  type TableFlow,
} from "@/lib/flow/table";
import type { Origin, Step } from "@/lib/flow/trail";
import type { NetworkId } from "@/lib/network";

/** What is known of an account: all of it from the table, else some pages. */
export type Reading = Payments | TableFlow;

export function isFromTable(reading: Reading): reading is TableFlow {
  return "assets" in reading;
}

/** What to read: what an account moved before or since an operation. */
export interface Wanted {
  address: string;
  asset?: string;
  past: Past;
  /** of the payments that Horizon has, where there is no table */
  pages: number;
}

/** What can be the money of a step: what moved after it came, or before. */
export function pastOf({ side, since }: Step): Past {
  return side === "out"
    ? { from: since }
    : { before: String(BigInt(since) + 1n) };
}

export function stepWanted(step: Step, pages: number): Wanted {
  const { address, asset } = step;
  return { address, asset, past: pastOf(step), pages };
}

export function readingQuery(
  network: NetworkId,
  { address, asset, past, pages }: Wanted,
) {
  const { from, before } = past;
  const isTable = hasTable(network);
  const range: PaymentRange =
    from === undefined
      ? { address, order: "desc", cursor: before, pages }
      : { address, order: "asc", cursor: String(BigInt(from) - 1n), pages };
  return queryOptions({
    // only the table adds up one asset at a time
    queryKey: [
      network,
      "reading",
      address,
      from,
      before,
      pages,
      isTable ? asset : undefined,
    ],
    queryFn: async ({ client, signal }): Promise<Reading> => {
      if (isTableUp(network)) {
        try {
          const ask = (wanted: string | undefined) =>
            fetchFlow(network, address, past, wanted, signal);
          const flow = await ask(asset);
          if (covers(flow, past)) {
            // its first answer can be about a token that is not followed here
            const [first] = flow.assets;
            return asset === undefined &&
              first !== undefined &&
              first !== flow.asset
              ? await ask(first)
              : flow;
          }
        } catch {
          // Horizon still knows the newest payments
          signal.throwIfAborted();
        }
      }
      return client.fetchQuery(paymentsQuery(network, range));
    },
    staleTime: 60_000,
  });
}

export function assetsIn(reading: Reading, address: string): string[] {
  return isFromTable(reading)
    ? reading.assets
    : assetsOf(reading.transfers, address);
}

/** Undefined while the table still shows another asset or account. */
export function flowedAt(
  reading: Reading,
  side: Side,
  { address, asset }: Origin,
): Flowed | undefined {
  if (!isFromTable(reading)) {
    return flowedOf(partiesOf(reading.transfers, address, side, asset));
  }
  if (reading.address !== address) {
    return undefined;
  }
  if (reading.count === 0) {
    return NOTHING_FLOWED;
  }
  return reading.asset === asset ? reading[side] : undefined;
}

const MANY = 4096;

/** True where the money of many people passes through at the same time. */
export function isBusy(reading: Reading, side: Side): boolean {
  return isFromTable(reading)
    ? reading[side].count >= MANY
    : isPageBusy(reading);
}
