import type { ReactNode } from "react";
import { InfoHint } from "@/components/info-hint";
import { ValueBar } from "@/features/entity-shell";
import { cn } from "@/lib/utils";

/**
 * Projects that belong together. Their title has a column of its own where
 * there is room for it, and stays in view as long as they do.
 */
export function Part({
  title,
  hint,
  about,
  action,
  isWide = false,
  children,
}: {
  /** missing while it loads */
  title?: string;
  hint?: string;
  about?: ReactNode;
  /** where the rest of them is */
  action?: ReactNode;
  /** whether they need the whole width, with the title above them */
  isWide?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-6 border-t border-border pt-7",
        !isWide && "lg:grid-cols-[13rem_minmax(0,1fr)]",
      )}
    >
      <header
        className={cn(
          "flex flex-wrap items-baseline gap-x-4 gap-y-1.5",
          !isWide &&
            "justify-between lg:sticky lg:top-20 lg:flex-col lg:justify-start lg:self-start",
        )}
      >
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold tracking-tight">
            {title ?? (
              <>
                <span className="sr-only">Loading</span>
                <ValueBar className="w-28" />
              </>
            )}
          </h2>
          {hint === undefined ? null : <InfoHint>{hint}</InfoHint>}
        </div>
        {about === undefined ? null : (
          <p
            className={cn(
              "order-last w-full text-pretty text-muted-foreground",
              isWide ? "sm:w-auto" : "lg:order-none",
            )}
          >
            {about}
          </p>
        )}
        {action}
      </header>
      {children}
    </section>
  );
}
