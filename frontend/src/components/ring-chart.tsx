import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { ANSWER_MS, between, DRAW_MS, play } from "@/lib/motion";
import { arcAt, type Arc } from "@/lib/ring";
import { useSeen } from "@/lib/use-seen";
import { cn } from "@/lib/utils";

const RADIUS = 43;
const WIDTH = 11;
const AROUND = 1000;
const GAP = 5;
const NOTHING: Arc = { start: 0, length: 0 };

/** How much of an arc is drawn, so that two of them stay apart. */
const inkOf = (length: number) =>
  length * AROUND > 2 * GAP ? length * AROUND - GAP : (length * AROUND) / 2;

interface Drawn {
  arcs: Arc[];
  division: string;
}

/** How a whole divides, with room in the middle for what it is in all. */
export function RingChart({
  label,
  arcs,
  colors,
  division,
  picked,
  onPick,
  textOf,
  children,
}: {
  label: string;
  arcs: Arc[];
  /** one for each arc */
  colors: string[];
  /** it moves when this changes, and follows at once when only amounts do */
  division: string;
  picked?: number;
  onPick: (index?: number, isTouch?: boolean) => void;
  /** what a part says, or all of them when none is picked */
  textOf: (index?: number) => string;
  children: ReactNode;
}) {
  const [watch, isSeen] = useSeen<HTMLDivElement>();
  const ring = useRef<SVGSVGElement>(null);
  const drawn = useRef<Drawn>(undefined);
  const last = arcs.length - 1;
  const places = JSON.stringify(arcs);

  useLayoutEffect(() => {
    const target: Arc[] = JSON.parse(places);
    const circles = [...ring.current!.children];
    const draw = (now: Arc[]) => {
      drawn.current = { arcs: now, division };
      for (const [index, circle] of circles.entries()) {
        const { start, length } = now[index];
        circle.setAttribute("stroke-dasharray", `${inkOf(length)} ${AROUND}`);
        circle.setAttribute("stroke-dashoffset", String(-start * AROUND));
      }
    };
    if (!isSeen) {
      draw(target.map(() => NOTHING));
      drawn.current = undefined;
      return;
    }
    const before = drawn.current;
    if (before?.division === division) {
      draw(target);
      return;
    }
    return play(before === undefined ? DRAW_MS : ANSWER_MS, (share) =>
      draw(
        target.map(({ start, length }, index) => {
          const from = before?.arcs[index] ?? NOTHING;
          return {
            start: between(from.start, start, share),
            length: between(from.length, length, share),
          };
        }),
      ),
    );
  }, [places, division, isSeen]);

  function follow(event: PointerEvent) {
    const { clientX, clientY, currentTarget, pointerType } = event;
    const { left, top, width } = currentTarget.getBoundingClientRect();
    const [x, y] = [clientX - left - width / 2, clientY - top - width / 2];
    const distance = (Math.hypot(x, y) / width) * 100;
    // clockwise, beginning at the top
    const turn = (Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1;
    const isOnRing = distance > RADIUS - 2 * WIDTH && distance < 50;
    onPick(isOnRing ? arcAt(arcs, turn) : undefined, pointerType === "touch");
  }

  function press(event: KeyboardEvent) {
    const next = {
      ArrowLeft: Math.max(0, (picked ?? 0) - 1),
      ArrowRight: Math.min(last, (picked ?? -1) + 1),
      Home: 0,
      End: last,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      onPick(next);
    }
  }

  return (
    <div
      ref={watch}
      // a slider is what a screen reader can walk through part by part
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={picked ?? 0}
      aria-valuetext={textOf(picked)}
      onPointerMove={follow}
      onPointerDown={follow}
      onPointerLeave={({ pointerType }) => {
        // a finger that is lifted would take the value with it
        if (pointerType === "mouse") {
          onPick(undefined);
        }
      }}
      onKeyDown={press}
      onBlur={() => onPick(undefined)}
      className="relative size-44 shrink-0 touch-pan-y rounded-full outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <svg
        ref={ring}
        viewBox="0 0 100 100"
        aria-hidden="true"
        className="size-full -rotate-90"
      >
        {colors.map((color, index) => (
          <circle
            key={color}
            cx="50"
            cy="50"
            r={RADIUS}
            fill="none"
            strokeWidth={WIDTH}
            pathLength={AROUND}
            className={cn(
              color,
              "transition-opacity motion-reduce:transition-none",
              picked !== undefined && picked !== index && "opacity-30",
            )}
          />
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        {children}
      </div>
    </div>
  );
}
