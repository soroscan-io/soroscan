import { useId, useLayoutEffect, useRef } from "react";
import { ChartSteps, type ChartProps } from "@/components/chart-steps";
import { DrawnOnce } from "@/components/drawn-once";
import type { AmountLines } from "@/lib/amount-lines";
import {
  linePath,
  sceneOf,
  surfacePath,
  wayBetween,
  zoomOf,
  type Scene,
} from "@/lib/amount-scene";
import { ANSWER_MS, play } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** How one of the amounts looks: what lies below its line, the line, and its dot. */
export interface LineColor {
  text: string;
  stroke: string;
  swatch: string;
}

const MOST_FILLED = 3; // the colors of more would mix to one that means nothing

const FADES = "transition-opacity duration-150 motion-reduce:transition-none";

/**
 * Amounts over time, each from nothing upwards, with gaps where none are known.
 * It moves from one state to the next by itself.
 */
export function AmountsChart({
  lines,
  colors,
  order,
  marked,
  total,
  hasTotal = false,
  ...chart
}: ChartProps & {
  lines: AmountLines;
  /** one for each amount */
  colors: LineColor[];
  /** the amounts to draw, the one on top of all others last */
  order: number[];
  /** the one that stands out from the others */
  marked?: number;
  /** the one that is the sum of the others */
  total?: number;
  /** whether the sum is drawn too */
  hasTotal?: boolean;
}) {
  const wash = useId();
  const drawing = useRef<SVGGElement>(null);
  const scene = useRef<Scene>(undefined);
  const { spots, ticks } = lines;
  const isLone = colors.length === 1;
  const highest = spots.map((day) => day[total ?? 0]);

  useLayoutEffect(() => {
    const group = drawing.current!;
    const draw = (now: Scene) => {
      scene.current = now;
      group.setAttribute("transform", zoomOf(now));
      for (const path of group.querySelectorAll("path")) {
        const line = Number(path.dataset.line);
        const pathOf = path.dataset.shape === "line" ? linePath : surfacePath;
        path.setAttribute("d", pathOf(now, line));
      }
    };
    const from = scene.current;
    const to = sceneOf(lines);
    if (from === undefined || from.lines === lines) {
      draw(to);
      return;
    }
    const way = wayBetween(from, to);
    return play(ANSWER_MS, (share) => draw(way(share)));
  }, [lines]);

  const lineOf = (line: number, className?: string) => (
    <path
      key={line}
      data-line={line}
      data-shape="line"
      fill="none"
      strokeWidth="2"
      strokeLinejoin="round"
      vectorEffect="non-scaling-stroke"
      className={cn(colors[line].stroke, FADES, className)}
    />
  );
  return (
    <ChartSteps spots={highest} {...chart}>
      {(shown, isPicked) => (
        <>
          <DrawnOnce className="draws-across">
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
              className="absolute inset-0 size-full overflow-visible"
            >
              <defs>
                {colors.map(({ text }, line) => (
                  <linearGradient
                    key={line}
                    id={`${wash}${line}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                    className={text}
                  >
                    <stop
                      offset="0"
                      stopColor="currentColor"
                      stopOpacity="0.5"
                    />
                    <stop
                      offset="0.5"
                      stopColor="currentColor"
                      stopOpacity="0.15"
                    />
                    <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                  </linearGradient>
                ))}
              </defs>
              {ticks.map(({ y }) => (
                <line
                  key={y}
                  x1="0"
                  x2="100"
                  y1={y * 100}
                  y2={y * 100}
                  vectorEffect="non-scaling-stroke"
                  className="level-in stroke-border"
                />
              ))}
              <g ref={drawing}>
                {/* the largest at the back, or it would tint all the others */}
                {order.toReversed().map((line, place) => (
                  <path
                    key={line}
                    data-line={line}
                    data-shape="surface"
                    fill={`url(#${wash}${line})`}
                    className={cn(
                      FADES,
                      "forced-color-adjust-none [print-color-adjust:exact]",
                      marked === undefined
                        ? place < MOST_FILLED
                          ? "opacity-70"
                          : "opacity-0"
                        : marked !== line && "opacity-0",
                    )}
                  />
                ))}
                {total === undefined
                  ? null
                  : lineOf(
                      total,
                      cn(
                        "[stroke-dasharray:3_4] [stroke-width:1.5]",
                        marked !== undefined && "opacity-60",
                        !hasTotal && "opacity-0",
                      ),
                    )}
                {colors.map((_, line) =>
                  line === total || order.includes(line)
                    ? null
                    : lineOf(line, "opacity-0"),
                )}
                {order.map((line) =>
                  lineOf(
                    line,
                    marked !== undefined && marked !== line
                      ? "opacity-30"
                      : undefined,
                  ),
                )}
                {/* again on top of all others, rather than moved there */}
                <g className="[&>path]:[stroke-width:3]">
                  {isLone
                    ? null
                    : order.map((line) =>
                        lineOf(line, marked === line ? undefined : "opacity-0"),
                      )}
                </g>
              </g>
            </svg>
          </DrawnOnce>
          {isPicked ? (
            <span
              className="pointer-events-none absolute inset-y-0"
              style={{ insetInlineStart: `${highest[shown].x * 100}%` }}
            >
              <span className="absolute inset-y-0 w-px bg-foreground/60" />
              {[...(total !== undefined && hasTotal ? [total] : []), ...order]
                .toSorted((a, b) => Number(a === marked) - Number(b === marked))
                .map((line) => (
                  <span
                    key={line}
                    data-dot={line}
                    className="absolute block size-2 -translate-x-1/2 -translate-y-1/2 rounded-[2px] bg-background ring-2 ring-background"
                    style={{ top: `${spots[shown][line].y * 100}%` }}
                  >
                    <span
                      className={cn(
                        "block size-full rounded-[2px]",
                        colors[line].swatch,
                      )}
                    />
                  </span>
                ))}
            </span>
          ) : null}
        </>
      )}
    </ChartSteps>
  );
}
