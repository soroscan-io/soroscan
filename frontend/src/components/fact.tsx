import type { ReactNode } from "react";
import { InfoHint } from "@/components/info-hint";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Small facts with their values at the far end, side by side on a tablet. */
export function FactList({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <dl
      className={cn(
        "grid gap-x-12 sm:max-lg:grid-cols-2 *:border-t *:border-border/60 *:first:border-t-0 sm:max-lg:*:nth-2:border-t-0",
        className,
      )}
    >
      {children}
    </dl>
  );
}

export function Fact({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** nothing while it loads */
  children?: ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-6 py-1.5">
      <dt className="flex items-center gap-1.5 text-muted-foreground">
        {label}
        {hint === undefined ? null : <InfoHint>{hint}</InfoHint>}
      </dt>
      <dd className="text-right font-mono font-medium">
        {children ?? (
          <span className="flex h-[1lh] items-center">
            <Skeleton className="h-4 w-20" />
          </span>
        )}
      </dd>
    </div>
  );
}
