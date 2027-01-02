import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import {
  keyOf,
  useBranches,
  type Branch,
  type BranchView,
} from "@/features/account/flow/use-branches";
import { useFollowing } from "@/features/account/flow/use-following";
import { readTrail, writeTrail, type TrailState } from "@/lib/flow/link";
import { lookAlikesIn } from "@/lib/flow/look-alikes";
import type { Party, Side } from "@/lib/flow/parties";
import {
  flowedAt,
  isBusy,
  pastOf,
  readingQuery,
  stepWanted,
} from "@/lib/flow/reading";
import type { Past } from "@/lib/flow/table";
import { dropSteps, openStep, START, type Step } from "@/lib/flow/trail";
import { labelsQuery, NO_LABELS } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";

/** Everything the money flow of an account shows, and what can be done to it. */
export function useFlow(address: string) {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [views, setViews] = useState<Record<string, BranchView>>({});
  const trail = readTrail(params);
  const { steps } = trail;
  const { start, assets, origin, branches, labels } = useBranches(
    address,
    trail,
    views,
  );
  const { following, follow, stop } = useFollowing(show);
  const parties = branches.flatMap((branch) => branch.parties);
  const own = branches
    .filter((branch) => branch.parent === START)
    .map(({ total }) => ({ address, total }));

  function change(next: Partial<TrailState>) {
    setParams(writeTrail(params, { ...trail, ...next }), {
      replace: true,
      preventScrollReset: true,
    });
  }

  function changeView({ key }: Branch, view: BranchView) {
    setViews((all) => ({ ...all, [key]: { ...all[key], ...view } }));
  }

  function startQuery(until: string | undefined) {
    return readingQuery(ACTIVE_NETWORK, {
      address,
      asset: origin.asset,
      past: { before: until },
      pages: trail.pages,
    });
  }

  // from the first step on the start shows a fixed moment, so that new
  // payments do not change a trail somebody is reading or has shared
  function fixedUntil() {
    const newest = start.data?.first;
    if (trail.until !== undefined || newest === undefined) {
      return trail.until;
    }
    const until = String(BigInt(newest.id) + 1n);
    client.setQueryData(startQuery(until).queryKey, start.data);
    return until;
  }

  function show(next: Step[]) {
    const until = next.length === 0 ? undefined : fixedUntil();
    change({ asset: origin.asset, until, steps: next });
  }

  async function reach(side: Side, trailSteps: Step[], index: number) {
    const step = index === START ? undefined : trailSteps[index];
    const reading = await client.fetchQuery(
      step === undefined
        ? startQuery(fixedUntil())
        : readingQuery(
            ACTIVE_NETWORK,
            stepWanted(step, views[keyOf(step)]?.pages ?? 1),
          ),
    );
    const { names } = await client
      .fetchQuery(labelsQuery(ACTIVE_NETWORK))
      .catch(() => NO_LABELS);
    return {
      parties: flowedAt(reading, side, step ?? origin)?.parties ?? [],
      names,
      isBusy: isBusy(reading, side),
    };
  }

  return {
    asset: origin.asset,
    assets,
    branches,
    following,
    labels,
    lookAlikes: lookAlikesIn([...own, ...parties]),
    origin,
    pages: trail.pages,
    start,
    steps,
    until: trail.until,
    chooseAsset(asset: string) {
      stop();
      change({ asset, until: undefined, steps: [] });
    },
    startOver() {
      stop();
      show([]);
    },
    follow(side: Side) {
      void follow(steps, origin, side, (trailSteps, index) =>
        reach(side, trailSteps, index),
      );
    },
    stopFollowing: stop,
    followAnyway(branch: Branch) {
      changeView(branch, { isFollowedAnyway: true });
    },
    readMore(branch: Branch) {
      if (branch.parent === START) {
        stop();
        change({ pages: trail.pages + 1 });
      } else {
        const pages = views[branch.key]?.pages ?? 1;
        changeView(branch, { pages: pages + 1 });
      }
    },
    showParties(branch: Branch, shown: number) {
      changeView(branch, { shown });
    },
    /** which payments a branch is made of */
    pastOf({ parent }: Branch): Past {
      return parent === START ? { before: trail.until } : pastOf(steps[parent]);
    },
    /** opens a party of a branch as the next hop, or closes it again */
    toggle(branch: Branch, party: Party, step: number | undefined) {
      stop();
      show(
        step === undefined
          ? openStep(steps, branch.parent, branch.side, party)
          : dropSteps(steps, (_, index) => index === step),
      );
    },
  };
}

export type Flow = ReturnType<typeof useFlow>;
