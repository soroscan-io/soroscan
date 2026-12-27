import { ProjectTile, TileSkeleton, type Note } from "@/features/projects/tile";
import type { ProjectEntry } from "@/lib/project-order";
import type { Findings } from "@/lib/project-search";
import { cn } from "@/lib/utils";

/** Projects side by side, as many as there is room for. */
export function Tiles({
  entries,
  count,
  hasKinds,
  isCounting,
  findings,
  hasFirst = false,
  note,
  className,
}: {
  /** missing while they load */
  entries?: ProjectEntry[];
  /** how many there will be */
  count: number;
  /** left out where all are of the same kind */
  hasKinds: boolean;
  /** whether it is not known yet how often they are called */
  isCounting?: boolean;
  findings?: Findings;
  /** whether the enter key of the search field opens the first one */
  hasFirst?: boolean;
  note?: Note;
  className?: string;
}) {
  return (
    <div className="@container">
      <ul
        className={cn(
          "grid grid-cols-1 gap-x-10 gap-y-8 @2xl:grid-cols-2 @5xl:grid-cols-3",
          className,
        )}
      >
        {entries === undefined
          ? Array.from({ length: count }, (_, index) => (
              <TileSkeleton key={index} />
            ))
          : entries.map((entry, index) => (
              <ProjectTile
                key={entry.project.id}
                entry={entry}
                hasKind={hasKinds}
                isCounting={isCounting}
                findings={findings}
                isFirst={hasFirst && index === 0}
                note={note}
              />
            ))}
      </ul>
    </div>
  );
}
