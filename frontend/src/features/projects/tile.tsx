import { memo } from "react";
import { AssetLogo } from "@/components/asset-icon";
import {
  ProjectPicture,
  ProjectPictureSkeleton,
} from "@/components/project-picture";
import { Sparkline } from "@/components/sparkline";
import { UntrustedText } from "@/components/untrusted-text";
import { CallGrowth } from "@/features/contracts/growth";
import { ValueBar } from "@/features/entity-shell";
import { ProjectWords } from "@/features/projects/words";
import { chainNow } from "@/lib/clock";
import { pulseOf } from "@/lib/curve";
import type { Award, Project } from "@/lib/labels";
import { sinceWhen, type ProjectEntry } from "@/lib/project-order";
import type { Findings } from "@/lib/project-search";
import { communityAwardsOf, type TotalUse } from "@/lib/projects";
import { cn } from "@/lib/utils";
import { dollarText } from "@/lib/value";

const PICTURE_SIZE = 48;
const FEW_TOKENS = 3;

const TILE = "relative isolate flex gap-3.5";
const LAST_LINE =
  "mt-auto flex flex-wrap items-center gap-x-2.5 pt-1.5 text-muted-foreground";
// has room for its longest part, and the others wrap out of sight
const ONE_LINE =
  "flex h-[1lh] w-min min-w-0 grow flex-wrap overflow-hidden whitespace-nowrap";

/** What stands beside the calls: their change, their start, or the money kept. */
export type Note = "change" | "start" | "worth";

function Worth({ worth }: Pick<ProjectEntry, "worth">) {
  return worth === undefined ? null : (
    <span className="ms-auto shrink-0">
      <span className="text-foreground">{dollarText(worth)}</span> kept
    </span>
  );
}

function Use({ use, note }: { use: TotalUse; note: Note }) {
  const { steps, calls } = use;
  return (
    <>
      <Sparkline
        spots={pulseOf(steps)}
        className="h-4 w-14 shrink-0 text-chart @max-sm:w-12 @max-xs:hidden"
      />
      <span className={cn(ONE_LINE, "gap-x-1")}>
        <span>
          <span className="text-foreground">
            {calls.toLocaleString("en-US")}
          </span>{" "}
          {calls === 1 ? "call" : "calls"}
        </span>{" "}
        <span>this week</span>
      </span>
      {note === "worth" ? null : (
        <span className="shrink-0">
          {note === "start" ? (
            sinceWhen(use, chainNow())
          ) : (
            <CallGrowth {...use} />
          )}
        </span>
      )}
    </>
  );
}

function Tokens({ tokens }: Pick<Project, "tokens">) {
  const rest = tokens.length - FEW_TOKENS;
  return (
    <span className={cn(ONE_LINE, "gap-x-3")}>
      {tokens.slice(0, FEW_TOKENS).map(({ code, issuer }) => (
        <span key={`${code}-${issuer}`} className="flex items-center gap-1.5">
          <AssetLogo code={code} issuer={issuer} size={16} />
          <UntrustedText value={code} maxLength={12} />
        </span>
      ))}
      {rest > 0 ? <span>{rest} more</span> : null}
    </span>
  );
}

function Funded({ awards }: { awards: Award[] }) {
  const [{ round }] = awards;
  return awards.length > 1 ? (
    `Funded by SCF ${awards.length} times`
  ) : (
    <span>
      Funded by SCF in {round.startsWith("#") ? "round " : ""}
      <UntrustedText value={round} maxLength={12} />
    </span>
  );
}

/** What there is to know at a glance: its use, its tokens, or who paid for it. */
function LastLine({
  entry: { project, contracts, use, worth },
  isCounting,
  note,
}: {
  entry: ProjectEntry;
  isCounting: boolean;
  note: Note;
}) {
  const { tokens } = project;
  const awards = communityAwardsOf(project);
  const content =
    isCounting && contracts > 0 ? (
      <ValueBar className="h-4 w-44" />
    ) : use && use.calls > 0 ? (
      <Use use={use} note={note} />
    ) : tokens.length > 0 ? (
      <Tokens tokens={tokens} />
    ) : use ? (
      use.firstCalledAt === undefined ? (
        "Not called directly this week"
      ) : (
        "Its first day is not over yet"
      )
    ) : awards.length > 0 ? (
      <Funded awards={awards} />
    ) : null;
  return (
    content && (
      <div className={LAST_LINE}>
        {content}
        {note === "worth" ? <Worth worth={worth} /> : null}
      </div>
    )
  );
}

/** One project in a few words, all of which lead to its page. */
export const ProjectTile = memo(function ProjectTile({
  entry,
  hasKind,
  isCounting = false,
  isFirst = false,
  findings,
  note = "change",
}: {
  entry: ProjectEntry;
  /** left out where all are of the same kind */
  hasKind: boolean;
  /** whether it is not known yet how often it is called */
  isCounting?: boolean;
  /** whether the enter key of the search field opens it */
  isFirst?: boolean;
  findings?: Findings;
  note?: Note;
}) {
  const { project } = entry;
  return (
    <li
      className={cn(
        TILE,
        "before:absolute before:-inset-3 before:-z-10 before:rounded-xl before:transition-colors hover:before:bg-muted/60",
        isFirst &&
          "pointer-fine:group-has-[form_input:focus]/finder:before:bg-muted/60",
      )}
    >
      <ProjectPicture
        project={project}
        size={PICTURE_SIZE}
        className="self-start"
      />
      <div className="flex min-w-0 grow flex-col">
        <ProjectWords
          project={project}
          hasKind={hasKind}
          findings={findings}
          className="font-medium outline-none after:absolute after:-inset-3 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-ring"
        />
        <LastLine entry={entry} isCounting={isCounting} note={note} />
      </div>
    </li>
  );
});

export function TileSkeleton() {
  return (
    <li className={TILE}>
      <ProjectPictureSkeleton size={PICTURE_SIZE} />
      <div className="min-w-0 grow">
        <ValueBar className="h-4 w-28" />
        <ValueBar className="h-4 w-full" />
        <ValueBar className="h-4 w-2/3" />
        <div className={LAST_LINE}>
          <ValueBar className="h-4 w-44" />
        </div>
      </div>
    </li>
  );
}
