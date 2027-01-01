import { DrawnOnce } from "@/components/drawn-once";
import { cn } from "@/lib/utils";

/** How much a part is of a whole, for the eye alone. */
export function ShareBar({
  part,
  whole,
  color,
}: {
  part: bigint;
  /** more than nothing */
  whole: bigint;
  /** a background color */
  color: string;
}) {
  return (
    <span
      aria-hidden="true"
      className="block h-1.5 rounded-full bg-muted-foreground/20"
    >
      <DrawnOnce className="grows">
        <span
          className={cn("block h-1.5 max-w-full min-w-1 rounded-full", color)}
          // a ratio for drawing only, never an amount to read
          style={{ width: `${Number((part * 1000n) / whole) / 10}%` }}
        />
      </DrawnOnce>
    </span>
  );
}
