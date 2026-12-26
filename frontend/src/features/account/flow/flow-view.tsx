import { BranchList, FollowButton } from "@/features/account/flow/branch-list";
import {
  FlowSceneContext,
  useFlowScene,
} from "@/features/account/flow/context";
import { FlowMap } from "@/features/account/flow/flow-map";
import { itemsOf, PARTY_HEIGHT } from "@/features/account/flow/items";
import { Amount } from "@/features/account/flow/parts";
import type { Branch } from "@/features/account/flow/use-branches";
import type { Flow } from "@/features/account/flow/use-flow";
import { layoutMap, type Group } from "@/lib/flow/layout";
import { totalOf } from "@/lib/flow/parties";
import { columnTitle } from "@/lib/flow/text";
import { START } from "@/lib/flow/trail";

const FEWEST_ON_MAP = 5;
const FEWEST_IN_LIST = 3;

function FlowList() {
  const { flow } = useFlowScene();
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-8 sm:grid-cols-2">
      {flow.branches
        .filter((branch) => branch.parent === START)
        .map((branch) => (
          <section key={branch.side}>
            <div className="flex flex-wrap items-start justify-between gap-2 pb-3">
              <div className="min-w-0 flex-1 basis-36">
                <h2 className="font-medium">
                  {columnTitle(branch.side === "out" ? 1 : -1)}
                </h2>
                {branch.payments === undefined ? null : (
                  <p className="text-muted-foreground">
                    <Amount
                      stroops={totalOf(branch.parties)}
                      asset={branch.asset}
                    />
                    {branch.side === "out" ? " sent" : " received"}
                  </p>
                )}
              </div>
              <FollowButton side={branch.side} />
            </div>
            <BranchList branch={branch} />
          </section>
        ))}
    </div>
  );
}

/** The trail as a map where there is room for columns, else as a list. */
export function FlowView({ flow, isWide }: { flow: Flow; isWide: boolean }) {
  const items = new Map(
    flow.branches.map((branch) => [
      branch,
      itemsOf(branch, flow.steps, isWide ? FEWEST_ON_MAP : FEWEST_IN_LIST),
    ]),
  );
  const scene = {
    flow,
    itemsOf: (branch: Branch) => items.get(branch) ?? [],
  };
  if (!isWide) {
    return (
      <FlowSceneContext value={scene}>
        <FlowList />
      </FlowSceneContext>
    );
  }

  const cardOf = (index: number) =>
    [...items.values()]
      .flat()
      .find((item) => item.kind === "party" && item.step === index)?.id;
  const groups = flow.branches.map((branch): [Branch, Group] => [
    branch,
    {
      parent: branch.parent === START ? undefined : cardOf(branch.parent),
      side: branch.side,
      depth: branch.depth,
      cards: scene.itemsOf(branch),
    },
  ]);
  const layout = layoutMap(
    PARTY_HEIGHT,
    groups.map(([, group]) => group),
  );
  return (
    <FlowSceneContext value={{ ...scene, layout }}>
      <FlowMap groups={groups} layout={layout} />
    </FlowSceneContext>
  );
}
