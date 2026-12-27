import {
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { nearestSpot, type Spot } from "@/lib/curve";
import { cn } from "@/lib/utils";

/** What every chart over time is given. */
export interface ChartProps {
  label: string;
  /** what one of its steps says: the value, and when it was */
  textOf: (index: number) => { value: string; moment: string };
  /** opens the step a reader clicks on */
  onOpen?: (index: number) => void;
  /** gives it its height */
  className: string;
}

/**
 * Walks through a drawing step by step, with the value of the step under the
 * pointer, under a finger, or where the arrow keys lead.
 */
export function ChartSteps({
  label,
  spots,
  textOf,
  onOpen,
  className,
  children,
}: ChartProps & {
  /** where its steps are, oldest first, and at least one */
  spots: Spot[];
  /** draws it; nothing is picked as long as nobody points at a step */
  children: (shown: number, isPicked: boolean) => ReactNode;
}) {
  const [picked, setPicked] = useState<number>();
  const last = spots.length - 1;
  const shown = Math.min(picked ?? last, last);
  const { value, moment } = textOf(shown);
  const across = `${spots[shown].x * 100}%`;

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
      {children(shown, picked !== undefined)}
      {picked === undefined ? null : (
        <span
          className="pointer-events-none absolute bottom-full z-10 mb-1 rounded-md border bg-popover px-2.5 py-1.5 whitespace-nowrap shadow-md"
          style={{
            left: across,
            // slides over its own width, so it never leaves the drawing
            transform: `translateX(-${across})`,
          }}
        >
          <span className="block font-mono font-medium">{value}</span>
          <span className="block text-muted-foreground">{moment}</span>
        </span>
      )}
    </div>
  );
}
