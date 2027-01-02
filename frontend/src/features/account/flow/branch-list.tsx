import { ChevronsLeft, ChevronsRight, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { boxStyle } from "@/features/account/flow/box-style";
import { ItemCard } from "@/features/account/flow/cards";
import { useFlowScene } from "@/features/account/flow/context";
import type { Branch } from "@/features/account/flow/use-branches";
import type { Flow } from "@/features/account/flow/use-flow";
import type { Side } from "@/lib/flow/parties";
import { columnTitle, OTHER_MONEY } from "@/lib/flow/text";
import { START } from "@/lib/flow/trail";

export function FollowButton({ side }: { side: Side }) {
  const { flow } = useFlowScene();
  const isRunning = flow.following === side;
  const parties = flow.branches.find(
    (branch) => branch.parent === START && branch.side === side,
  )?.parties;
  const Icon = side === "out" ? ChevronsRight : ChevronsLeft;
  return (
    <Button
      variant="outline"
      disabled={parties?.length === 0}
      title={
        side === "out"
          ? "Opens the account that got the most, hop after hop, until the trail ends"
          : "Opens the account that sent the most, hop after hop, until the trail ends"
      }
      onClick={() => (isRunning ? flow.stopFollowing() : flow.follow(side))}
    >
      {isRunning ? (
        <>
          <Square aria-hidden="true" className="fill-current" />
          Stop
        </>
      ) : (
        <>
          <Icon aria-hidden="true" />
          {side === "out" ? "Follow the largest" : "Trace the largest"}
        </>
      )}
    </Button>
  );
}

function childOf(flow: Flow, step: number | undefined): Branch | undefined {
  return step === undefined
    ? undefined
    : flow.branches.find((branch) => branch.parent === step);
}

/** The cards of a branch, each with the branch that hangs on it. */
export function BranchList({ branch }: { branch: Branch }) {
  const { flow, layout, itemsOf } = useFlowScene();
  return (
    <ul className={layout === undefined ? "flex flex-col gap-2" : undefined}>
      {itemsOf(branch).map((item) => {
        const box = layout?.cards.get(item.id);
        const child = childOf(
          flow,
          item.kind === "party" ? item.step : undefined,
        );
        return (
          <li key={item.id}>
            <div style={box && boxStyle(box)} className="tx-row-in">
              <ItemCard branch={branch} item={item} />
            </div>
            {child === undefined ? null : layout === undefined ? (
              <div className="ms-3 mt-2 border-s-2 border-chart ps-3">
                <p className="pb-2 text-muted-foreground">
                  {columnTitle(child.side === "out" ? 2 : -2)}{" "}
                  <span className="text-xs">({OTHER_MONEY})</span>
                </p>
                <BranchList branch={child} />
              </div>
            ) : (
              <BranchList branch={child} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
