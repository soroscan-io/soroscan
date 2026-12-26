import {
  keepPreviousData,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { NAMES_PER_REQUEST, type Names } from "@/lib/directory";
import type { TrailState } from "@/lib/flow/link";
import { assetsOf, partiesOf, type Party, type Side } from "@/lib/flow/parties";
import {
  namesQuery,
  paymentsQuery,
  rangeOf,
  type Payments,
} from "@/lib/flow/queries";
import {
  endOf,
  pathTo,
  START,
  type Origin,
  type Step,
  type TrailEnd,
} from "@/lib/flow/trail";
import { ACTIVE_NETWORK } from "@/lib/network";

/** The accounts next to one account on the trail, on one side of it. */
export interface Branch {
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
  parties: Party[];
  /** undefined while they load, or when loading them failed */
  payments?: Payments;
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

export function partiesAt(
  payments: Payments | undefined,
  side: Side,
  { address, asset }: Origin,
): Party[] {
  return payments === undefined
    ? []
    : partiesOf(payments.transfers, address, side, asset);
}

/** Asks for the largest parties' names, as many as one request can take. */
export function namesFor(parties: Party[][], start?: string) {
  const room = Math.floor((NAMES_PER_REQUEST - 1) / parties.length);
  const addresses = parties.flatMap((side) =>
    side.slice(0, room).map((party) => party.address),
  );
  return namesQuery(ACTIVE_NETWORK, [
    ...new Set(start === undefined ? addresses : [start, ...addresses]),
  ]);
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
    ...paymentsQuery(ACTIVE_NETWORK, {
      address,
      order: "desc",
      cursor: trail.until,
      pages: trail.pages,
    }),
    placeholderData: keepPreviousData,
  });
  const assets =
    start.data === undefined ? [] : assetsOf(start.data.transfers, address);
  const origin = { address, asset: trail.asset ?? assets[0] ?? "XLM" };

  const stepResults = useQueries({
    queries: steps.map((step, index) => {
      const pages = views[keyOf(step)]?.pages ?? 1;
      const query = (count: number) =>
        paymentsQuery(ACTIVE_NETWORK, rangeOf(step, count));
      return {
        ...query(pages),
        enabled: endOf(steps, index, origin) === undefined,
        placeholderData: () => client.getQueryData(query(pages - 1).queryKey),
      };
    }),
  });

  const incoming = partiesAt(start.data, "in", origin);
  const outgoing = partiesAt(start.data, "out", origin);
  const stepParties = steps.map((step, index) =>
    partiesAt(stepResults[index].data, step.side, step),
  );
  const nameResults = useQueries({
    queries: [
      {
        ...namesFor([incoming, outgoing], address),
        enabled: start.data !== undefined,
      },
      ...stepParties.map((parties) => ({
        ...namesFor([parties]),
        enabled: parties.length > 0,
      })),
    ],
  });
  const names: Names = Object.assign(
    {},
    ...nameResults.map(({ data }) => data),
  );

  const startBranch = (side: Side, parties: Party[]): Branch => ({
    ...origin,
    key: side,
    parent: START,
    side,
    depth: 1,
    parties,
    payments: start.data,
    isError: start.isError,
    isReadingMore: start.isPlaceholderData,
    shown: views[side]?.shown,
    reload: () => void start.refetch(),
  });
  const stepBranch = (step: Step, index: number): Branch => {
    const key = keyOf(step);
    const result = stepResults[index];
    const end = endOf(steps, index, origin, names[step.address]);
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
      end: end === "exchange" && isFollowedAnyway ? undefined : end,
      parties: stepParties[index],
      payments: result.data,
      isError: result.isError,
      isReadingMore: result.isPlaceholderData,
      shown: views[key]?.shown,
      reload: () => void result.refetch(),
    };
  };
  const branches = [
    startBranch("in", incoming),
    startBranch("out", outgoing),
    ...steps.map(stepBranch),
  ];

  return { start, assets, origin, branches, names };
}
