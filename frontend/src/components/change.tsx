import type { ReactNode } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import type { Direction } from "@/lib/growth";
import { cn } from "@/lib/utils";

/** How something moved, told by an arrow and not by its sign alone. */
export function Change({
  direction,
  className,
  children,
}: {
  direction: Direction;
  className?: string;
  children: ReactNode;
}) {
  const Icon = direction === "down" ? TrendingDown : TrendingUp;
  return (
    <span className={cn("inline-flex items-baseline gap-1.5", className)}>
      {direction === "same" ? null : (
        <Icon className="size-4 self-center" aria-hidden="true" />
      )}
      {children}
    </span>
  );
}
