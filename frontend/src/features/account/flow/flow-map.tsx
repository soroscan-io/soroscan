import { useLayoutEffect, useRef } from "react";
import { boxStyle, rem } from "@/features/account/flow/box-style";
import { BranchList, FollowButton } from "@/features/account/flow/branch-list";
import { StartCard } from "@/features/account/flow/cards";
import { useFlowScene } from "@/features/account/flow/context";
import type { Branch } from "@/features/account/flow/use-branches";
import type { Flow } from "@/features/account/flow/use-flow";
import {
  CARD_WIDTH,
  connectorsOf,
  type Group,
  type MapLayout,
} from "@/lib/flow/layout";
import { columnTitle, OTHER_MONEY } from "@/lib/flow/text";
import { cn } from "@/lib/utils";

interface FlowMapProps {
  /** every branch with the cards it has on the map */
  groups: Array<[Branch, Group]>;
  layout: MapLayout;
}

function Connectors({ groups, layout }: FlowMapProps) {
  const { itemsOf } = useFlowScene();
  const { width, height } = layout;
  const lines = groups.flatMap(([branch, group]) => {
    const items = new Map(
      itemsOf(branch)
        .filter(({ kind }) => kind !== "show-more" && kind !== "read-more")
        .map((item) => [item.id, item]),
    );
    const cards = group.cards.filter(({ id }) => items.has(id));
    return connectorsOf(layout, { ...group, cards }, (id) => {
      const item = items.get(id);
      return item?.kind === "party" ? item.party.share : 0;
    }).map((line) => {
      const item = items.get(line.id);
      return {
        ...line,
        isOpen: item?.kind === "party" && item.step !== undefined,
      };
    });
  });
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      style={{ width: rem(width), height: rem(height) }}
      className="pointer-events-none absolute inset-0"
      fill="none"
    >
      {lines
        // the open trail lies on top of the lines it crosses
        .sort((a, b) => Number(a.isOpen) - Number(b.isOpen))
        .map(({ id, path, width: thickness, isOpen }) => (
          <path
            key={id}
            d={path}
            strokeWidth={thickness}
            className={
              isOpen ? "stroke-chart/70" : "stroke-muted-foreground/25"
            }
          />
        ))}
    </svg>
  );
}

/**
 * Brings a column that was just opened into view. A column added on the left
 * pushes the map to the right, so what the reader looked at is put back in
 * place first.
 */
function useColumnInView({ width, start, columns }: MapLayout, flow: Flow) {
  const scroller = useRef<HTMLDivElement>(null);
  const seen = useRef({ start: start.x, steps: flow.steps.length });
  const opened = flow.branches.at(-1)!;
  const isRight = opened.side === "out";
  const column = columns.get(isRight ? opened.depth : -opened.depth) ?? 0;

  useLayoutEffect(() => {
    const box = scroller.current!;
    const unit = box.scrollWidth / width;
    const before = seen.current;
    seen.current = { start: start.x, steps: flow.steps.length };
    if (start.x !== before.start) {
      const shift = (start.x - before.start) * unit;
      box.scrollBy({ left: shift, behavior: "instant" });
    }
    if (flow.steps.length > before.steps) {
      const leftmost = (column + CARD_WIDTH) * unit - box.clientWidth;
      box.scrollTo({
        left: isRight
          ? Math.max(box.scrollLeft, leftmost)
          : Math.min(box.scrollLeft, column * unit),
      });
    }
  }, [flow.steps.length, start.x, width, column, isRight]);

  return scroller;
}

/** One column per hop, with the account in view between both sides. */
export function FlowMap({ groups, layout }: FlowMapProps) {
  const { flow } = useFlowScene();
  const { width, height, start, columns } = layout;
  const [incoming, outgoing] = flow.branches;
  const scroller = useColumnInView(layout, flow);

  return (
    <div
      ref={scroller}
      className="-m-1 overflow-x-auto p-1 pb-4 motion-safe:scroll-smooth"
    >
      <div style={{ width: rem(width) }}>
        <div className="relative h-10">
          {[...columns].map(([column, x]) => (
            <div
              key={column}
              style={{ left: rem(x), width: rem(CARD_WIDTH) }}
              className="absolute flex h-7 items-center justify-between"
            >
              <h2
                className={cn(
                  column === 0 ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {columnTitle(column)}
              </h2>
              {Math.abs(column) === 1 ? (
                <FollowButton side={column > 0 ? "out" : "in"} />
              ) : column === 0 ? null : (
                <span className="text-xs text-muted-foreground">
                  {OTHER_MONEY}
                </span>
              )}
            </div>
          ))}
        </div>
        <div className="relative" style={{ height: rem(height) }}>
          <Connectors groups={groups} layout={layout} />
          <BranchList branch={incoming} />
          <div style={boxStyle(start)}>
            <StartCard />
          </div>
          <BranchList branch={outgoing} />
        </div>
      </div>
    </div>
  );
}
