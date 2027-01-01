import { ArrowDown, ArrowUp } from "lucide-react";
import { cn } from "@/lib/utils";

/** The title of a column that can put the rows in order. */
export function OrderButton({
  label,
  isUp,
  isPicked,
  isBefore,
  onPick,
}: {
  label: string;
  isUp: boolean;
  isPicked: boolean;
  /** whether the arrow goes first, so that the label ends with its numbers */
  isBefore: boolean;
  onPick: () => void;
}) {
  const Arrow = isUp ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onPick}
      className={cn(
        "touchable group/order inline-flex items-center gap-1 align-top transition-colors hover:text-foreground",
        isPicked && "text-foreground",
      )}
    >
      {label}
      <Arrow
        aria-hidden="true"
        className={cn(
          "size-3.5",
          // beside the label, which then ends where its numbers do and takes
          // no more room than they need
          isBefore && "absolute end-full me-1 @max-sm:me-0.5 @max-sm:size-3",
          !isPicked &&
            "opacity-0 group-hover/order:opacity-60 group-focus-visible/order:opacity-60",
        )}
      />
    </button>
  );
}
