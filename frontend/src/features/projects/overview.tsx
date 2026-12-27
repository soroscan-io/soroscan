import { Link } from "react-router";
import { Part } from "@/features/projects/part";
import type { Note } from "@/features/projects/tile";
import { Tiles } from "@/features/projects/tiles";
import { chainNow } from "@/lib/clock";
import { appPath } from "@/lib/network";
import {
  ENOUGH_CALLS,
  inOrder,
  NEW_DAYS,
  newOf,
  risingOf,
  type ProjectEntry,
} from "@/lib/project-order";
import { isIn, type ProjectGroup } from "@/lib/projects";

const FEW = 4;
const SOME = 6;
// one below the other they take more room
const THREE_ON_A_PHONE = "@max-2xl:[&>:nth-child(n+4)]:hidden";
const FOUR_ON_A_PHONE = "@max-2xl:[&>:nth-child(n+5)]:hidden";

/** A few that stand out, unless there are none. */
function Highlights({
  title,
  hint,
  entries,
  note,
}: {
  title: string;
  hint: string;
  /** missing while they load */
  entries?: ProjectEntry[];
  note?: Note;
}) {
  return entries?.length === 0 ? null : (
    <Part title={title} hint={hint}>
      <Tiles
        entries={entries?.slice(0, FEW)}
        count={FEW}
        hasKinds
        note={note}
        className={THREE_ON_A_PHONE}
      />
    </Part>
  );
}

function GroupPart({
  group,
  entries,
  total,
  onLeadOn,
}: {
  group: ProjectGroup;
  /** missing while they load */
  entries?: ProjectEntry[];
  /** known before their order is */
  total?: number;
  onLeadOn: () => void;
}) {
  return (
    <Part
      title={group.title}
      about={group.about}
      action={
        <Link
          to={appPath(`?tab=${group.tab}`)}
          onClick={onLeadOn}
          className="touchable text-link transition-colors hover:text-link-hover"
        >
          See all {total}
          <span className="sr-only"> in {group.title}</span>
        </Link>
      }
    >
      <Tiles
        entries={entries?.slice(0, SOME)}
        count={Math.min(SOME, total ?? SOME)}
        hasKinds={group.kinds?.length !== 1}
        className={FOUR_ON_A_PHONE}
      />
    </Part>
  );
}

/** Some of everything, for whoever does not know yet what to look for. */
export function Overview({
  groups,
  entries,
  isCounting,
  isUncounted,
  onLeadOn,
}: {
  /** without the one that has them all */
  groups: ProjectGroup[];
  /** missing while they load */
  entries?: ProjectEntry[];
  /** whether it is not known yet how often they are called */
  isCounting: boolean;
  /** whether that could not be loaded */
  isUncounted: boolean;
  /** when somebody opens one of the groups */
  onLeadOn: () => void;
}) {
  const counted = isCounting ? undefined : entries;
  return (
    <div className="flex flex-col gap-12">
      {isUncounted ? null : (
        <>
          <Highlights
            title="Rising this week"
            hint={`The largest growth in calls on the week before, among those with ${ENOUGH_CALLS} calls or more in both weeks.`}
            entries={counted && risingOf(counted)}
          />
          <Highlights
            title="New"
            hint={`Called for the first time within the last ${NEW_DAYS} days, the most used first.`}
            entries={counted && newOf(counted, chainNow())}
            note="start"
          />
        </>
      )}
      {groups.map((group) => {
        const isMember = ({ project }: ProjectEntry) => isIn(group, project);
        return (
          <GroupPart
            key={group.tab}
            group={group}
            total={entries?.filter(isMember).length}
            entries={counted && inOrder(counted.filter(isMember), "used")}
            onLeadOn={onLeadOn}
          />
        );
      })}
    </div>
  );
}
