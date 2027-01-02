import {
  keepPreviousData,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { TrailState } from "@/lib/flow/link";
import { NOTHING_FLOWED, type Flowed, type Side } from "@/lib/flow/parties";
import {
  assetsIn,
  flowedAt,
  readingQuery,
  stepWanted,
  type Reading,
} from "@/lib/flow/reading";
import {
  endOf,
  pathTo,
  START,
  type Origin,
  type Step,
  type TrailEnd,
} from "@/lib/flow/trail";
import { useLabels } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";

/** The accounts next to one account on the trail, on one side of it. */
export interface Branch extends Flowed {
  key: string;
  /** the step whose neighbours these are, or START */
  parent: number;
  side: Side;
  /** hops away from the start, from 1 */
  depth: number;
  /** the account in between, and the asset followed through it */
  address: string;
  asset: string;
  /** why the money is not followed any further */
  end?: TrailEnd;
  /** undefined while it loads, or when loading it failed */
  reading?: Reading;
  isError: boolean;
  isReadingMore: boolean;
  /** how many parties the reader asked to see */
  shown?: number;
  reload: () => void;
}

/** What the reader changed about one branch; a link does not carry it. */
export interface BranchView {
  shown?: number;
  pages?: number;
  isFollowedAnyway?: boolean;
}

export function keyOf({ side, address, since, asset }: Step): string {
  return [side, address, since, asset].join("/");
}

function readAt(
  reading: Reading | undefined,
  side: Side,
  origin: Origin,
): Flowed & Pick<Branch, "reading"> {
  const flowed = reading && flowedAt(reading, side, origin);
  return flowed === undefined ? NOTHING_FLOWED : { ...flowed, reading };
}

/** Loads the start and every open step, and lists who is next to them. */
export function useBranches(
  address: string,
  trail: TrailState,
  views: Record<string, BranchView>,
) {
  const client = useQueryClient();
  const { steps } = trail;
  const start = useQuery({
    ...readingQuery(ACTIVE_NETWORK, {
      address,
      asset: trail.asset,
      past: { before: trail.until },
      pages: trail.pages,
    }),
    placeholderData: keepPreviousData,
  });
  const assets = start.data === undefined ? [] : assetsIn(start.data, address);
  const origin = { address, asset: trail.asset ?? assets[0] ?? "XLM" };

  const stepResults = useQueries({
    queries: steps.map((step, index) => {
      const pages = views[keyOf(step)]?.pages ?? 1;
      const query = (count: number) =>
        readingQuery(ACTIVE_NETWORK, stepWanted(step, count));
      return {
        ...query(pages),
        enabled: endOf(steps, index, origin) === undefined,
        placeholderData: () => client.getQueryData(query(pages - 1).queryKey),
      };
    }),
  });

  const labels = useLabels();

  const startBranch = (side: Side): Branch => ({
    ...origin,
    ...readAt(start.data, side, origin),
    key: side,
    parent: START,
    side,
    depth: 1,
    isError: start.isError,
    isReadingMore: start.isPlaceholderData,
    shown: views[side]?.shown,
    reload: () => void start.refetch(),
  });
  const stepBranch = (step: Step, index: number): Branch => {
    const key = keyOf(step);
    const result = stepResults[index];
    const end = endOf(steps, index, origin, labels.names.get(step.address));
    const isFollowedAnyway =
      views[key]?.isFollowedAnyway === true ||
      steps.some(({ parent }) => parent === index);
    return {
      key,
      parent: index,
      side: step.side,
      depth: pathTo(steps, index, origin).length,
      address: step.address,
      asset: step.asset,
      ...readAt(result.data, step.side, step),
      end: end === "exchange" && isFollowedAnyway ? undefined : end,
      isError: result.isError,
      isReadingMore: result.isPlaceholderData,
      shown: views[key]?.shown,
      reload: () => void result.refetch(),
    };
  };
  const branches = [
    startBranch("in"),
    startBranch("out"),
    ...steps.map(stepBranch),
  ];

  return { start, assets, origin, branches, labels };
}
