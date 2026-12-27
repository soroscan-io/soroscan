import { useId } from "react";
import { ChartSteps, type ChartProps } from "@/components/chart-steps";
import { place, type Spot } from "@/lib/curve";

/** Something measured over time, with the value under the pointer. */
export function LineChart({
  spots,
  ...chart
}: ChartProps & {
  /** oldest first, and at least one */
  spots: Spot[];
}) {
  const wash = useId();
  const [first, last] = [spots[0], spots[spots.length - 1]];
  const line = `M${spots.map(place).join("L")}`;
  const area = `${line}L${place({ x: last.x, y: 1 })}L${place({ x: first.x, y: 1 })}Z`;
  return (
    <ChartSteps spots={spots} {...chart}>
      {(shown, isPicked) => (
        <>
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
            <path d={area} fill={`url(#${wash})`} />
            <path
              d={line}
              fill="none"
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              className="stroke-chart"
            />
          </svg>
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
