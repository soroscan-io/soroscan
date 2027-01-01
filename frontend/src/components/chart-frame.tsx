import type { ReactNode } from "react";

/** A height of a drawing, from nothing at the top to one at the bottom. */
export interface Level {
  y: number;
  label: string;
}

/** Stands around a drawing: what its heights mean, and when it begins and ends. */
export function ChartFrame({
  levels,
  moments,
  children,
}: {
  levels: Level[];
  /** the first one, those in between, and the last one */
  moments: string[];
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 pt-2">
      <div
        aria-hidden="true"
        className="relative max-w-24 min-w-5 text-end text-xs text-muted-foreground"
      >
        {levels.map(({ y, label }, index) => (
          <div key={index}>
            {/* gives the column its width, which a placed word does not */}
            <span className="invisible block h-0 overflow-hidden">{label}</span>
            <span
              className="absolute end-0 w-max max-w-full -translate-y-1/2"
              style={{ top: `${y * 100}%` }}
            >
              {label}
            </span>
          </div>
        ))}
      </div>
      {children}
      <p className="col-start-2 flex justify-between pt-2 text-xs text-muted-foreground">
        {moments.map((moment, index) => (
          <span
            key={index}
            className={
              index === 0 || index === moments.length - 1
                ? undefined
                : "@max-md:hidden"
            }
          >
            {moment}
          </span>
        ))}
      </p>
    </div>
  );
}
