import type { ReactNode } from "react";
import { InfoHint } from "@/components/info-hint";
import { cn } from "@/lib/utils";

/**
 * One topic of a page. It sits right on the page: a surface of its own is
 * kept for warnings, so that one always means something.
 */
export function Panel({
  title,
  hint,
  action,
  className,
  children,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  /** what stands at the far end of the title */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section data-slot="panel" className={cn("@container min-w-0", className)}>
      {title === undefined ? null : (
        <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-3">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-medium">{title}</h2>
            {hint === undefined ? null : <InfoHint>{hint}</InfoHint>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

/** What a page has to say when there is nothing else to show. */
export function Message({ children }: { children: ReactNode }) {
  return (
    <Panel>
      <p className="text-muted-foreground">{children}</p>
    </Panel>
  );
}

/** The main topics of a page, with the smaller ones beside or below them. */
export function Columns({
  lead,
  aside,
  children,
}: {
  /** comes before everything on a phone, and on top of the aside elsewhere */
  lead?: ReactNode;
  aside: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "grid gap-10 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-x-12",
        lead && "lg:grid-rows-[auto_1fr]",
      )}
    >
      {lead ? <div className="min-w-0 lg:col-start-2">{lead}</div> : null}
      <div
        className={cn(
          "flex min-w-0 flex-col gap-10 lg:col-start-1 lg:row-start-1",
          lead && "lg:row-span-2",
        )}
      >
        {children}
      </div>
      <aside className="flex min-w-0 flex-col gap-10 lg:col-start-2">
        {aside}
      </aside>
    </div>
  );
}
