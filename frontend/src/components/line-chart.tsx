import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { nearestSpot, place, type Spot } from "@/lib/curve";
import { cn } from "@/lib/utils";

/** Something measured over time, with the value under the pointer. */
export function LineChart({
  label,
  spots,
  textOf,
  onOpen,
  className,
}: {
  label: string;
  /** oldest first, and at least one */
  spots: Spot[];
  /** what one of them says: the value, and when it was */
  textOf: (index: number) => { value: string; moment: string };
  /** opens the one a reader clicks on */
  onOpen?: (index: number) => void;
  /** gives it its height */
  className: string;
}) {
  const [picked, setPicked] = useState<number>();
  const wash = useId();
  const last = spots.length - 1;
  const shown = Math.min(picked ?? last, last);
  const spot = spots[shown];
  const line = `M${spots.map(place).join("L")}`;
  const area = `${line}L${place({ x: spots[last].x, y: 1 })}L${place({ x: spots[0].x, y: 1 })}Z`;
  const { value, moment } = textOf(shown);

  function follow(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    setPicked(nearestSpot(spots, (event.clientX - left) / width));
  }

  function press(event: KeyboardEvent) {
    const next = {
      ArrowLeft: Math.max(0, shown - 1),
      ArrowRight: Math.min(last, shown + 1),
      Home: 0,
      End: last,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      setPicked(next);
    } else if (event.key === "Enter") {
      onOpen?.(shown);
    }
  }

  return (
    <div
      // a slider is what a screen reader can walk through point by point
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={shown}
      aria-valuetext={`${value}, ${moment}`}
      onPointerMove={follow}
      onPointerDown={follow}
      onPointerLeave={({ pointerType }) => {
        // a finger that is lifted would take the value with it
        if (pointerType === "mouse") {
          setPicked(undefined);
        }
      }}
      onPointerCancel={() => setPicked(undefined)}
      onClick={() => onOpen?.(shown)}
      onKeyDown={press}
      onBlur={() => setPicked(undefined)}
      className={cn(
        "relative touch-pan-y rounded-sm outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring",
        onOpen && "cursor-pointer",
        className,
      )}
    >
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
        {picked === undefined ? null : (
          <span
            className="absolute inset-y-0 w-px bg-muted-foreground/50"
            style={{ insetInlineStart: `${spot.x * 100}%` }}
          />
        )}
        <span
          className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] bg-chart ring-2 ring-background"
          style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }}
        />
        {picked === undefined ? null : (
          <span
            className="absolute bottom-full z-10 mb-1 rounded-md border bg-popover px-2.5 py-1.5 whitespace-nowrap shadow-md"
            style={{
              left: `${spot.x * 100}%`,
              // slides over its own width, so it never leaves the drawing
              transform: `translateX(-${spot.x * 100}%)`,
            }}
          >
            <span className="block font-mono font-medium">{value}</span>
            <span className="block text-muted-foreground">{moment}</span>
          </span>
        )}
      </div>
    </div>
  );
}
