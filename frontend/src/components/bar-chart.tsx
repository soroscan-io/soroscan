import { ChartSteps, type ChartProps } from "@/components/chart-steps";
import { slotsOf } from "@/lib/curve";
import { cn } from "@/lib/utils";

/** What stands below one of the bars. */
interface BarMark {
  index: number;
  text: string;
  /** left out where there is little room */
  isMinor: boolean;
}

const MANY = 40;

/** An amount for each step of time, with the one under the pointer in numbers. */
export function BarChart({
  amounts,
  marks,
  ...chart
}: ChartProps & {
  /** oldest first, and at least one */
  amounts: number[];
  marks: BarMark[];
}) {
  const spots = slotsOf(amounts);
  // whole pixels, because the eye sees when one gap is wider than the next
  const room =
    amounts.length > MANY ? "px-px @2xl:px-0.5" : "px-[1.5px] @2xl:px-1";
  return (
    <div className="@container">
      <ChartSteps spots={spots} {...chart}>
        {(shown, isPicked) => (
          <div className="absolute inset-0 flex">
            {spots.map(({ y }, index) => (
              <span
                key={index}
                className={cn(
                  "flex min-w-0 flex-1 items-end justify-center",
                  room,
                )}
              >
                <span
                  className={cn(
                    "w-full max-w-10 rounded-t-[3px] bg-chart motion-safe:transition-[height,opacity] motion-safe:duration-300 @2xl:max-w-12",
                    // high contrast colors and paper would both hide it
                    "forced-color-adjust-none [print-color-adjust:exact]",
                    amounts[index] > 0 && "min-h-px",
                    isPicked && index !== shown && "opacity-40",
                  )}
                  style={{ height: `${(1 - y) * 100}%` }}
                />
              </span>
            ))}
          </div>
        )}
      </ChartSteps>
      <div
        aria-hidden="true"
        className="relative mt-2 h-4 text-xs text-muted-foreground"
      >
        {marks.map(({ index, text, isMinor }) => {
          const across = spots[index].x * 100;
          return (
            <span
              key={index}
              className={cn(
                "absolute whitespace-nowrap",
                isMinor && "@max-md:hidden",
              )}
              style={{
                left: `${across}%`,
                // below the middle of its bar, but never past the drawing
                transform: `translateX(clamp(${-across}cqw, -50%, ${100 - across}cqw - 100%))`,
              }}
            >
              {text}
            </span>
          );
        })}
      </div>
    </div>
  );
}
