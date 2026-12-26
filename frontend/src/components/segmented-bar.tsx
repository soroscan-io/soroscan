import { cn } from "@/lib/utils";

export interface Segment {
  label: string;
  amount: bigint;
  /** a background color, also worn by the swatch next to the figure */
  color: string;
}

/**
 * How a whole divides, as one thin bar. The figures stand beside it as text,
 * so there is nothing here for a screen reader.
 */
export function SegmentedBar({
  segments,
  className,
}: {
  segments: Segment[];
  className?: string;
}) {
  const total = segments.reduce((sum, { amount }) => sum + amount, 0n);
  if (total === 0n) {
    return null;
  }
  return (
    <div
      className={cn("flex h-2 gap-0.5 overflow-hidden rounded-full", className)}
      aria-hidden="true"
    >
      {segments
        .filter(({ amount }) => amount > 0n)
        .map(({ label, amount, color }) => (
          <span
            key={label}
            className={cn("min-w-1 basis-0", color)}
            // a ratio for drawing only, never an amount to read
            style={{ flexGrow: Number((amount * 10_000n) / total) }}
          />
        ))}
    </div>
  );
}

/** Ties a figure to its part of the bar. */
export function Swatch({ color }: { color: string }) {
  return (
    <span
      className={cn("inline-block size-2 shrink-0 rounded-xs", color)}
      aria-hidden="true"
    />
  );
}
