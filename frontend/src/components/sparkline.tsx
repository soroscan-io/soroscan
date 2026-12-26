import { place, type Spot } from "@/lib/curve";
import { cn } from "@/lib/utils";

/** The shape of a line and nothing else; its numbers stand beside it. */
export function Sparkline({
  spots,
  className,
}: {
  spots: Spot[];
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn("overflow-visible", className)}
    >
      <path
        d={`M${spots.map(place).join("L")}`}
        fill="none"
        strokeWidth="1.5"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        className="stroke-current"
      />
    </svg>
  );
}
