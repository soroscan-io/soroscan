import type { ReactNode } from "react";
import { InfoHint } from "@/components/info-hint";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** The numbers a page leads with, next to each other. */
export function StatRow({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <dl
      className={cn(
        // with large text a phone has no room for two of them
        "grid gap-x-6 gap-y-5 border-y border-border/60 py-5 min-[18rem]:grid-cols-2 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none",
        className,
      )}
    >
      {children}
    </dl>
  );
}

/** What a number is, also while it loads. */
export interface StatName {
  label: ReactNode;
  hint?: ReactNode;
  /** its place in the row, for the order they come in */
  index: number;
  className?: string;
}

/**
 * A number a page leads with: what it is, the number, and what it says.
 * Goes into a dl.
 */
export function Stat({
  label,
  value,
  sub,
  hint,
  index,
  className,
}: StatName & {
  value: ReactNode;
  sub?: ReactNode;
}) {
  return (
    <div
      className={cn("tx-row-in flex min-w-0 flex-col gap-1", className)}
      style={{ animationDelay: `calc(${index} * var(--duration-stagger))` }}
    >
      <dt className="flex items-center gap-1.5 text-muted-foreground">
        {label}
        {hint === undefined ? null : <InfoHint>{hint}</InfoHint>}
      </dt>
      <dd className="font-mono text-xl font-bold tabular-nums">{value}</dd>
      {sub === undefined ? null : (
        <dd className="wrap-anywhere text-muted-foreground tabular-nums">
          {sub}
        </dd>
      )}
    </div>
  );
}

/** What a number says, with room for two lines where it is narrow. */
export function StatNote({ children }: { children: ReactNode }) {
  return (
    <span className="@container block">
      <span className="block @max-[13rem]:min-h-[2lh]">{children}</span>
    </span>
  );
}

/** A number that is on its way, with room for the lines below it. */
export function StatSkeleton({
  lines = 1,
  sub,
  ...name
}: StatName & {
  lines?: number;
  /** in place of plain lines, where their number depends on the room */
  sub?: ReactNode;
}) {
  return (
    <Stat
      {...name}
      value={
        <span className="flex h-[1lh] items-center">
          <Skeleton className="h-6 w-28" />
        </span>
      }
      sub={
        sub ??
        Array.from({ length: lines }, (_, line) => (
          <span key={line} className="flex h-[1lh] items-center">
            <Skeleton className="h-4 w-36 max-w-full" />
          </span>
        ))
      }
    />
  );
}
