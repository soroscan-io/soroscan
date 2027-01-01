import { useLayoutEffect, useRef } from "react";
import { TAB_PILL } from "@/features/entity-tabs";
import { ANSWER_MS, EASE, isStill } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** Slides what marks the picked choice from where it is seen now to its place. */
function usePill(picked: string) {
  const group = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const [all, mark] = [group.current!, pill.current!];
    function put() {
      const button = all.querySelector<HTMLElement>("[aria-pressed=true]");
      if (button === null) {
        return;
      }
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = button;
      Object.assign(mark.style, {
        transform: `translate(${offsetLeft}px, ${offsetTop}px)`,
        width: `${offsetWidth}px`,
        height: `${offsetHeight}px`,
      });
    }
    const { transform, width, height } = getComputedStyle(mark);
    const isPlaced = mark.style.width !== "";
    put();
    if (isPlaced && !isStill()) {
      const { style } = mark;
      for (const move of mark.getAnimations()) {
        move.cancel();
      }
      mark.animate(
        [
          { transform, width, height },
          {
            transform: style.transform,
            width: style.width,
            height: style.height,
          },
        ],
        { duration: ANSWER_MS, easing: EASE },
      );
    }
    // its letters can arrive late, and another width can break the line
    const observer = new ResizeObserver(put);
    observer.observe(all);
    return () => observer.disconnect();
  }, [picked]);

  return { group, pill };
}

/** Chooses how much time a chart covers, or what else it is about. */
export function PeriodPicker<Period extends string>({
  periods,
  picked,
  label = "Period",
  onPick,
}: {
  periods: { value: Period; label: string }[];
  picked: Period;
  label?: string;
  onPick: (period: Period) => void;
}) {
  const { group, pill } = usePill(picked);
  return (
    <div
      ref={group}
      role="group"
      aria-label={label}
      className="relative isolate flex flex-wrap gap-1"
    >
      <span
        ref={pill}
        aria-hidden="true"
        className="absolute top-0 left-0 -z-10 rounded-lg bg-foreground"
      />
      {periods.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === picked}
          data-state={value === picked ? "active" : undefined}
          onClick={() => onPick(value)}
          className={cn(
            TAB_PILL,
            "font-medium transition-colors motion-reduce:transition-none data-[state=active]:bg-transparent dark:data-[state=active]:bg-transparent",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
