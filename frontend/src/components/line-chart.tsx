import { useId, useLayoutEffect, useRef } from "react";
import { ChartSteps, type ChartProps } from "@/components/chart-steps";
import { DrawnOnce } from "@/components/drawn-once";
import { place, type Spot } from "@/lib/curve";
import { ANSWER_MS, between, play } from "@/lib/motion";
import { spotsBetween } from "@/lib/spots";

const lineOf = (spots: Spot[]) => `M${spots.map(place).join("L")}`;

function areaOf(spots: Spot[], floor: number): string {
  const [first, last] = [spots[0], spots[spots.length - 1]];
  return `${lineOf(spots)}L${place({ x: last.x, y: floor })}L${place({ x: first.x, y: floor })}Z`;
}

/** Something measured over time, with the value under the pointer. */
export function LineChart({
  spots,
  zero,
  moves = false,
  ...chart
}: ChartProps & {
  /** oldest first, and at least one */
  spots: Spot[];
  /** the height where nothing is, for what can go below it too */
  zero?: number;
  /** whether it draws itself once, and turns into the next line by itself */
  moves?: boolean;
}) {
  const wash = useId();
  const floor = zero ?? 1;
  const surface = useRef<SVGPathElement>(null);
  const level = useRef<SVGLineElement>(null);
  const line = useRef<SVGPathElement>(null);
  const drawn = useRef<{ spots: Spot[]; floor: number }>(undefined);

  useLayoutEffect(() => {
    const from = drawn.current;
    drawn.current = { spots, floor };
    if (!moves || from === undefined || lineOf(from.spots) === lineOf(spots)) {
      return;
    }
    const way = spotsBetween(from.spots, spots);
    return play(ANSWER_MS, (share) => {
      const now = {
        spots: way(share),
        floor: between(from.floor, floor, share),
      };
      drawn.current = now;
      surface.current?.setAttribute("d", areaOf(now.spots, now.floor));
      line.current?.setAttribute("d", lineOf(now.spots));
      for (const end of ["y1", "y2"]) {
        level.current?.setAttribute(end, String(now.floor * 100));
      }
    });
  }, [spots, floor, moves]);

  const drawing = (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="absolute inset-0 size-full overflow-visible"
    >
      <defs>
        <linearGradient id={wash} x1="0" y1="0" x2="0" y2="1">
          <stop
            offset="0"
            stopColor="var(--chart)"
            className="[stop-opacity:0.3] dark:[stop-opacity:0.2]"
          />
          <stop offset="1" stopColor="var(--chart)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        ref={surface}
        d={areaOf(spots, floor)}
        // a wash that fades downwards would be strongest at a loss's zero
        {...(zero === undefined
          ? { fill: `url(#${wash})` }
          : { className: "fill-chart/15" })}
      />
      {zero === undefined ? null : (
        <line
          ref={level}
          x1="0"
          x2="100"
          y1={zero * 100}
          y2={zero * 100}
          vectorEffect="non-scaling-stroke"
          className="stroke-muted-foreground/50"
        />
      )}
      <path
        ref={line}
        d={lineOf(spots)}
        fill="none"
        strokeWidth="2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        className="stroke-chart"
      />
    </svg>
  );
  return (
    <ChartSteps spots={spots} {...chart}>
      {(shown, isPicked) => (
        <>
          {moves ? (
            <DrawnOnce className="draws-across">{drawing}</DrawnOnce>
          ) : (
            drawing
          )}
          <div className="pointer-events-none absolute inset-0">
            {isPicked ? (
              <span
                className="absolute inset-y-0 w-px bg-muted-foreground/50"
                style={{ insetInlineStart: `${spots[shown].x * 100}%` }}
              />
            ) : null}
            <span
              className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] bg-chart ring-2 ring-background"
              style={{
                left: `${spots[shown].x * 100}%`,
                top: `${spots[shown].y * 100}%`,
              }}
            />
          </div>
        </>
      )}
    </ChartSteps>
  );
}
