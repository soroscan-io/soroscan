import { Link } from "react-router";
import { UntrustedText } from "@/components/untrusted-text";
import { Website } from "@/components/website";
import type { Span } from "@/lib/format";
import type { Project } from "@/lib/labels";
import type { Findings, Reason } from "@/lib/project-search";
import { kindWord, projectPath } from "@/lib/projects";

/** What was found of a project that is not always shown. */
function Because({
  reason: { what, text },
  marksIn,
}: {
  reason: Reason;
  marksIn?: (shown: string) => Span[];
}) {
  const look = { maxLength: 60, className: "text-foreground", marksIn };
  return (
    <p className="text-muted-foreground">
      {what}{" "}
      {what === "Website" ? (
        <Website name={text} {...look} />
      ) : (
        <UntrustedText value={text} {...look} />
      )}
    </p>
  );
}

/** Which project it is and what it does, with what was searched for marked. */
export function ProjectWords({
  project,
  hasKind,
  findings,
  className,
}: {
  project: Project;
  /** left out where all are of the same kind */
  hasKind: boolean;
  findings?: Findings;
  /** for the link that its name is */
  className: string;
}) {
  const because = findings?.hits.get(project.id)?.because;
  const marksInName =
    findings && ((shown: string) => findings.marksIn(shown, true));
  return (
    <>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <Link to={projectPath(project)} className={className}>
          <UntrustedText
            value={project.name}
            maxLength={60}
            marksIn={marksInName}
          />
        </Link>
        {hasKind ? (
          <span className="text-xs text-muted-foreground">
            <UntrustedText
              value={kindWord(project.kind)}
              maxLength={30}
              marksIn={findings?.marksIn}
            />
          </span>
        ) : null}
        {project.isGone ? (
          <span className="text-xs text-muted-foreground">
            No longer online
          </span>
        ) : null}
      </p>
      <p className="text-pretty text-muted-foreground">
        <UntrustedText value={project.about} marksIn={findings?.marksIn} />
      </p>
      {because === undefined ? null : (
        <Because reason={because} marksIn={marksInName} />
      )}
    </>
  );
}
