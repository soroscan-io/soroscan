import { Link } from "react-router";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { Tiles } from "@/features/projects/tiles";
import type { Project } from "@/lib/labels";
import { appPath } from "@/lib/network";
import { similarTo, type ProjectEntry } from "@/lib/project-order";
import { groupOf } from "@/lib/projects";

const FEW = 6;

/** Others that do something alike, for whoever looks around. */
export function MoreProjects({
  project,
  entries,
  isCounting,
}: {
  project: Project;
  /** all of the list, this one too */
  entries: ProjectEntry[];
  /** whether it is not known yet which are used the most */
  isCounting: boolean;
}) {
  const { tab, title, kinds } = groupOf(project);
  const others = similarTo(project, entries);
  return others.length === 0 ? null : (
    <Panel
      title={tab === "more" ? "More projects" : `More in ${title}`}
      action={
        <Link
          to={appPath(`/projects?tab=${tab}`)}
          className="touchable text-link transition-colors hover:text-link-hover"
        >
          All {others.length + 1}
          <span className="sr-only"> in {title}</span>
        </Link>
      }
    >
      <Tiles
        entries={isCounting ? undefined : others.slice(0, FEW)}
        count={Math.min(FEW, others.length)}
        hasKinds={kinds?.length !== 1}
      />
    </Panel>
  );
}

export function MoreProjectsSkeleton() {
  return (
    <Panel title={<Skeleton className="h-7 w-36" />}>
      <Tiles count={FEW} hasKinds />
    </Panel>
  );
}
