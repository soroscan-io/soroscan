import type { ReactNode } from "react";
import { Link } from "react-router";
import { count } from "@/lib/flow/text";
import { appPath } from "@/lib/network";
import type { Obstacle } from "@/lib/project-obstacle";

const LINK = "text-link transition-colors hover:text-link-hover";

function are(projects: number): string {
  return `${projects === 1 ? "is" : "are"} ${count(projects, "project")}`;
}

function Advice({ next, children }: { next: ReactNode; children: ReactNode }) {
  return (
    // in line with the title beside it
    <div className="flex max-w-2xl flex-col items-start gap-3 lg:pt-1">
      <p className="text-pretty text-muted-foreground">{children}</p>
      {next}
    </div>
  );
}

function Choice({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} className={`touchable ${LINK}`}>
      {children}
    </button>
  );
}

/** What to do where no project is left. */
export function NothingFound({
  obstacle,
  onEverywhere,
  onUnfilter,
  onClear,
}: {
  obstacle: Obstacle;
  onEverywhere: () => void;
  onUnfilter: () => void;
  onClear: () => void;
}) {
  switch (obstacle.kind) {
    case "group":
      return (
        <Advice
          next={<Choice onClick={onEverywhere}>Look in all groups</Choice>}
        >
          In other groups there {are(obstacle.others)}.
        </Advice>
      );
    case "filters":
      return (
        <Advice
          next={<Choice onClick={onUnfilter}>Turn the filters off</Choice>}
        >
          Without them there {are(obstacle.others)}.
        </Advice>
      );
    case "unowned":
      return (
        <Advice
          next={
            <Link to={appPath(obstacle.path)} className={LINK}>
              Open the page of this {obstacle.word}
            </Link>
          }
        >
          What is known about it stands on its own page.
        </Advice>
      );
    case "text":
      return (
        <Advice next={<Choice onClick={onClear}>Clear the search</Choice>}>
          You can search for a name, for what a project does, for a token such
          as USDC, or for an address.
        </Advice>
      );
  }
}
