import { queryOptions } from "@tanstack/react-query";
import { UpstreamError } from "@/lib/failover";
import { betweenParams, type Between } from "@/lib/flow/table";
import { START, type Origin, type Step } from "@/lib/flow/trail";
import type { Money } from "@/lib/flow/transfers";
import { indexerGet } from "@/lib/indexer/client";
import { NETWORKS, type NetworkId } from "@/lib/network";

const NOT_FOUND = 404;

const END_REASONS = [
  "kept",
  "pooled",
  "busy",
  "exchange",
  "destroyed",
  "limit",
] as const;

/** Why a part of the money was not followed further. */
export type EndReason = (typeof END_REASONS)[number];

export interface TrailStop {
  /** undefined for money that no longer exists */
  address?: string;
  /** another asset than the one followed when it was traded on the way */
  money: Money;
  /** how much of the sum at the start this is, in the units of that */
  share: bigint;
  reason: EndReason;
}

/** All places that the money of one card was last seen at. */
export interface WholeTrail {
  /** false where there was too much to follow all of it */
  isComplete: boolean;
  stroops: bigint;
  /** the payments or trades that brought it, the first and the last of them */
  count: number;
  startedAt: string;
  endedAt: string;
  /** the newest moment that was looked at */
  readUntil: string;
  /** payments and trades that passed it on */
  stepCount: number;
  /** the largest ones, and how many there are in all */
  stops: TrailStop[];
  stopCount: number;
}

/**
 * The card that was opened first next to the account of the page. Later cards
 * are sums of everything that went on from there, not only of its money.
 */
export function ownCard(
  steps: Step[],
  { address, asset }: Origin,
  until: string | undefined,
): Between | undefined {
  const party = steps.find(
    ({ side, parent, address: to }) =>
      parent === START && side === "out" && to.startsWith("G"),
  );
  return (
    party && { address, asset, side: "out", party, past: { before: until } }
  );
}

interface StopBody {
  address?: string;
  token?: string;
  share?: string;
  amount?: string;
  reason?: string;
}

interface TrailBody {
  amount: string;
  count: number;
  oldest: { closed_at?: string };
  newest: { closed_at?: string };
  last_closed_at: string;
  step_count: number;
  end_count: number;
  is_complete: boolean;
  ends: StopBody[];
}

function malformed() {
  return new UpstreamError("trail: malformed response body");
}

const DIGITS = /^\d+$/;

function readStroops(text: string | undefined): bigint {
  if (text === undefined || !DIGITS.test(text)) {
    throw malformed();
  }
  return BigInt(text);
}

function readStop(body: StopBody): TrailStop {
  const { address, token, amount, share, reason } = body;
  const known = END_REASONS.find((name) => name === reason);
  if (known === undefined || token === undefined) {
    throw malformed();
  }
  return {
    address,
    money: { asset: token, stroops: readStroops(amount) },
    share: readStroops(share),
    reason: known,
  };
}

export function readWholeTrail(body: Partial<TrailBody>): WholeTrail {
  const { count, oldest, newest, ends } = body;
  const { last_closed_at, step_count, end_count, is_complete } = body;
  if (
    count === undefined ||
    oldest?.closed_at === undefined ||
    newest?.closed_at === undefined ||
    last_closed_at === undefined ||
    step_count === undefined ||
    end_count === undefined ||
    is_complete === undefined ||
    !Array.isArray(ends)
  ) {
    throw malformed();
  }
  return {
    isComplete: is_complete,
    stroops: readStroops(body.amount),
    count,
    startedAt: oldest.closed_at,
    endedAt: newest.closed_at,
    readUntil: last_closed_at,
    stepCount: step_count,
    stops: ends.map(readStop),
    stopCount: end_count,
  };
}

/** Null for payments that are not in the table. */
export function wholeTrailQuery(network: NetworkId, card: Between | undefined) {
  const urls = NETWORKS[network].trailUrls;
  const path =
    card && `/accounts/${card.address}/flow/ends?${betweenParams(card)}`;
  return queryOptions({
    queryKey: [network, "trail", path],
    enabled: path !== undefined && urls.length > 0,
    queryFn: async ({ signal }) => {
      try {
        return readWholeTrail(
          await indexerGet<TrailBody>(network, path!, signal, urls),
        );
      } catch (error) {
        if (error instanceof UpstreamError && error.status === NOT_FOUND) {
          return null;
        }
        throw error;
      }
    },
    staleTime: 60_000,
  });
}
