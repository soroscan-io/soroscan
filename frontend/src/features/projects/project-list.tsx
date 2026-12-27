import type { ReactNode } from "react";
import { Link } from "react-router";
import { AssetLink } from "@/components/asset-link";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  StackedWord,
  type Column,
} from "@/components/data-table";
import { Panel } from "@/components/panel";
import {
  ProjectPicture,
  ProjectPictureSkeleton,
} from "@/components/project-picture";
import { Sparkline } from "@/components/sparkline";
import { UntrustedText } from "@/components/untrusted-text";
import { CallGrowth } from "@/features/contracts/growth";
import { ValueBar } from "@/features/entity-shell";
import { pulseOf } from "@/lib/curve";
import type { Project } from "@/lib/labels";
import { kindWord, projectPath, type TotalUse } from "@/lib/projects";
import { cn } from "@/lib/utils";

const PICTURE_SIZE = 32;
const FEW_TOKENS = 3;
const FEW_ROWS = 10;

const PROJECT = "w-full max-w-0 stacked:max-w-none stacked:basis-full";
const TOKENS = "@max-4xl:hidden";
const BESIDE = "stacked:hidden";
const LAST_LINE = "stacked:pt-1.5";

/** What a list of projects shows of each, where any of them has it. */
export interface Parts {
  /** left out in a group where all are of the same kind */
  hasKinds: boolean;
  hasTokens: boolean;
  hasContracts: boolean;
  /** not where they could not be loaded either */
  hasCalls: boolean;
}

export interface ProjectEntry {
  project: Project;
  contracts: number;
  /** missing without a contract, and while it loads */
  use?: TotalUse;
}

function Tokens({ tokens }: Pick<Project, "tokens">) {
  const rest = tokens.length - FEW_TOKENS;
  return tokens.length === 0 ? (
    <NoValue />
  ) : (
    <span className="flex flex-wrap gap-x-3 gap-y-1">
      {tokens.slice(0, FEW_TOKENS).map(({ code, issuer }) => (
        <AssetLink
          key={`${code}-${issuer}`}
          code={code}
          issuer={issuer}
          showDomain={false}
        />
      ))}
      {rest > 0 ? (
        <span className="text-muted-foreground">{rest} more</span>
      ) : null}
    </span>
  );
}

function Description({
  project,
  hasKind,
}: {
  project: Project;
  hasKind: boolean;
}) {
  return (
    <>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <Link
          to={projectPath(project)}
          className="font-medium text-link transition-colors hover:text-link-hover"
        >
          <UntrustedText value={project.name} maxLength={60} />
        </Link>
        {hasKind ? (
          <span className="text-xs text-muted-foreground">
            <UntrustedText value={kindWord(project.kind)} maxLength={30} />
          </span>
        ) : null}
      </p>
      <p className="text-pretty text-muted-foreground">
        <UntrustedText value={project.about} />
      </p>
    </>
  );
}

function ProjectRow({ entry, parts }: { entry?: ProjectEntry; parts: Parts }) {
  const use = entry?.use;
  const isUncounted = entry?.contracts === 0;
  const orBar = (bar: string, value: (use: TotalUse) => ReactNode) =>
    use !== undefined ? (
      value(use)
    ) : isUncounted ? (
      <NoValue />
    ) : (
      <ValueBar className={cn("ms-auto h-4", bar)} />
    );
  return (
    <DataRow>
      <DataCell className={PROJECT}>
        <div className="flex items-start gap-3">
          {entry === undefined ? (
            <ProjectPictureSkeleton size={PICTURE_SIZE} />
          ) : (
            <ProjectPicture project={entry.project} size={PICTURE_SIZE} />
          )}
          <div className="min-w-0 grow">
            {entry === undefined ? (
              <>
                <ValueBar className="h-4 w-32" />
                <ValueBar className="h-4 w-full max-w-96" />
                <span className="hidden stacked:block">
                  <ValueBar className="h-4 w-2/3" />
                </span>
              </>
            ) : (
              <Description project={entry.project} hasKind={parts.hasKinds} />
            )}
          </div>
        </div>
      </DataCell>
      {parts.hasTokens ? (
        <DataCell className={cn(TOKENS, BESIDE)}>
          <span className="block w-44">
            {entry === undefined ? (
              <ValueBar className="h-4 w-24" />
            ) : (
              <Tokens tokens={entry.project.tokens} />
            )}
          </span>
        </DataCell>
      ) : null}
      {parts.hasContracts ? (
        <DataCell
          numeric
          tight
          className={cn("stacked:ms-11", LAST_LINE, isUncounted && BESIDE)}
        >
          {entry === undefined ? (
            <ValueBar className="ms-auto h-4 w-6 stacked:w-20" />
          ) : isUncounted ? (
            <NoValue />
          ) : (
            <>
              <span className="font-mono">{entry.contracts}</span>
              <StackedWord>
                {entry.contracts === 1 ? " contract" : " contracts"}
              </StackedWord>
            </>
          )}
        </DataCell>
      ) : null}
      {parts.hasCalls ? (
        <>
          <DataCell tight className={BESIDE}>
            {orBar("w-16", ({ steps }) => (
              <Sparkline
                spots={pulseOf(steps)}
                className="block h-5 w-16 text-chart"
              />
            ))}
          </DataCell>
          <DataCell numeric tight className={BESIDE}>
            <span className="block min-w-20">{orBar("w-14", CallGrowth)}</span>
          </DataCell>
          <DataCell
            numeric
            tight
            className={cn(LAST_LINE, isUncounted && BESIDE)}
          >
            <span className="block min-w-20 stacked:min-w-0">
              {orBar("w-16", ({ calls }) => (
                <>
                  <span className="font-mono">
                    {calls.toLocaleString("en-US")}
                  </span>
                  <StackedWord>{calls === 1 ? " call" : " calls"}</StackedWord>
                </>
              ))}
            </span>
          </DataCell>
        </>
      ) : null}
    </DataRow>
  );
}

/** Projects below each other: what each of them is, and how much it is used. */
export function ProjectList({
  entries,
  parts,
}: {
  /** missing while they load */
  entries?: ProjectEntry[];
  parts: Parts;
}) {
  const columns: Column[] = [
    { label: "Project" },
    ...(parts.hasTokens
      ? [{ label: "Tokens", className: cn(TOKENS, BESIDE) }]
      : []),
    ...(parts.hasContracts
      ? [{ label: "Contracts", numeric: true, tight: true }]
      : []),
    ...(parts.hasCalls
      ? [
          { label: "Trend", tight: true },
          { label: "Change", numeric: true, tight: true },
          { label: "Calls", numeric: true, tight: true },
        ]
      : []),
  ];
  return (
    <Panel>
      <DataTable columns={columns} stacks>
        {entries === undefined
          ? Array.from({ length: FEW_ROWS }, (_, index) => (
              <ProjectRow key={index} parts={parts} />
            ))
          : entries.map((entry) => (
              <ProjectRow key={entry.project.id} entry={entry} parts={parts} />
            ))}
      </DataTable>
    </Panel>
  );
}
