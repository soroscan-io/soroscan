import {
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { nearestSpot, type Spot } from "@/lib/curve";
import { cn } from "@/lib/utils";

/** Which step is read, for a drawing that leaves it to others to say so. */
export interface ReadStep {
  picked?: number;
  onPick: (index?: number, at?: Pointed) => void;
}

/** What is known of whoever points at a step, which the keyboard does not. */
export interface Pointed {
  /** the height, as a share from the top */
  y: number;
  isTouch: boolean;
}

/** What every chart over time is given. */
export interface ChartProps {
  label: string;
  /** what one of its steps says: the value, and when it was */
  textOf: (index: number) => { value: string; moment: string };
  /** the step that is read, where its value stands in a place of its own */
  reading?: ReadStep;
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
  reading,
  onOpen,
  className,
  children,
}: ChartProps & {
  /** where its steps are, oldest first, and at least one */
  spots: Spot[];
  /** draws it; nothing is picked as long as nobody points at a step */
  children: (shown: number, isPicked: boolean) => ReactNode;
}) {
  const [own, setOwn] = useState<number>();
  const picked = reading === undefined ? own : reading.picked;
  const setPicked = reading?.onPick ?? setOwn;
  const lastPointer = useRef("");
  // where a finger came down, as long as it has not gone across
  const down = useRef<{ x: number; y: number }>(undefined);
  const last = spots.length - 1;
  const shown = Math.min(picked ?? last, last);
  const { value, moment } = textOf(shown);
  const across = `${spots[shown].x * 100}%`;

  function pickAt(
    { clientX, clientY, currentTarget }: MouseEvent<HTMLDivElement>,
    isTouch: boolean,
  ) {
    const { left, top, width, height } = currentTarget.getBoundingClientRect();
    setPicked(nearestSpot(spots, (clientX - left) / width), {
      y: (clientY - top) / height,
      isTouch,
    });
  }

  const canScroll = ({ pointerType }: PointerEvent) =>
    reading !== undefined && pointerType === "touch";

  function follow(event: PointerEvent<HTMLDivElement>) {
    const { current: start } = down;
    if (canScroll(event) && start !== undefined) {
      const [x, y] = [event.clientX - start.x, event.clientY - start.y];
      if (Math.abs(x) <= Math.abs(y)) {
        return;
      }
      down.current = undefined;
    }
    pickAt(event, event.pointerType === "touch");
  }

  function pressDown(event: PointerEvent<HTMLDivElement>) {
    lastPointer.current = event.pointerType;
    if (canScroll(event)) {
      // it may only want to scroll past
      down.current = { x: event.clientX, y: event.clientY };
    } else {
      follow(event);
    }
  }

  function press(event: MouseEvent<HTMLDivElement>) {
    if (reading !== undefined) {
      pickAt(event, lastPointer.current === "touch");
    }
    onOpen?.(shown);
  }

  function walk(event: KeyboardEvent) {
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
      onPointerDown={pressDown}
      onPointerLeave={({ pointerType }) => {
        // a finger that is lifted would take the value with it
        if (pointerType === "mouse") {
          setPicked(undefined);
        }
      }}
      onPointerCancel={() => {
        if (reading === undefined) {
          setPicked(undefined);
        }
      }}
      onClick={press}
      onKeyDown={walk}
      onBlur={() => setPicked(undefined)}
      className={cn(
        "relative touch-pan-y rounded-sm outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring",
        onOpen && "cursor-pointer",
        className,
      )}
    >
      {children(shown, picked !== undefined)}
      {picked === undefined || reading !== undefined ? null : (
        <span
          className="pointer-events-none absolute bottom-full z-10 mb-1 rounded-md border bg-popover w-max max-w-full px-2.5 py-1.5 whitespace-nowrap shadow-md"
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
