import type { ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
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
import { CallGrowth } from "@/features/contracts/growth";
import { ValueBar } from "@/features/entity-shell";
import { ProjectWords } from "@/features/projects/words";
import { pulseOf } from "@/lib/curve";
import { formatMonth } from "@/lib/format";
import type { Project } from "@/lib/labels";
import type { ProjectEntry, Sort } from "@/lib/project-order";
import type { Findings } from "@/lib/project-search";
import type { TotalUse } from "@/lib/projects";
import { cn } from "@/lib/utils";

const PICTURE_SIZE = 32;
const FEW_TOKENS = 3;

const PROJECT = "w-full max-w-0 stacked:max-w-none stacked:basis-full";
const TOKENS = "@max-5xl:hidden stacked:hidden";
const LAST_LINE = "stacked:pt-1.5";

type Fact = "contracts" | "since" | "change";

/** Where a fact goes. A phone has room for the one that the order is about. */
function placeOf(fact: Fact, sort: Sort): string {
  const shown: Fact =
    sort === "newest" ? "since" : sort === "rising" ? "change" : "contracts";
  if (fact === shown) {
    // in line with the words beside the picture, also with large text
    return cn(LAST_LINE, "stacked:ms-[calc(32px+--spacing(3))]");
  }
  return cn("stacked:hidden", fact === "since" && "@max-4xl:hidden");
}

/** What a list of projects shows of each, where any of them has it. */
export interface Parts {
  /** left out in a group where all are of the same kind */
  hasKinds: boolean;
  hasTokens: boolean;
  hasContracts: boolean;
  /** not where they could not be loaded either */
  hasCalls: boolean;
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

function ProjectRow({
  entry,
  parts,
  findings,
  sort,
}: {
  /** missing while it loads */
  entry?: ProjectEntry;
  parts: Parts;
  findings?: Findings;
  sort: Sort;
}) {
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
              <ProjectWords
                project={entry.project}
                hasKind={parts.hasKinds}
                findings={findings}
                className="font-medium text-link transition-colors hover:text-link-hover"
              />
            )}
          </div>
        </div>
      </DataCell>
      {parts.hasTokens ? (
        <DataCell className={TOKENS}>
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
          className={cn(
            placeOf("contracts", sort),
            isUncounted && "stacked:hidden",
          )}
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
          <DataCell numeric tight className={placeOf("since", sort)}>
            {orBar("w-16", ({ inUseSince }) =>
              inUseSince === undefined ? (
                <NoValue />
              ) : (
                <>
                  <StackedWord>since </StackedWord>
                  {formatMonth(Date.parse(inUseSince))}
                </>
              ),
            )}
          </DataCell>
          <DataCell tight className="stacked:hidden">
            {orBar("w-16", ({ steps }) => (
              <Sparkline
                spots={pulseOf(steps)}
                className="block h-5 w-16 text-chart"
              />
            ))}
          </DataCell>
          <DataCell numeric tight className={placeOf("change", sort)}>
            <span className="block min-w-20 stacked:min-w-0">
              {orBar("w-14", CallGrowth)}
            </span>
          </DataCell>
          <DataCell
            numeric
            tight
            className={cn(LAST_LINE, isUncounted && "stacked:hidden")}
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

/** The title of a column that can put the rows in order. */
function OrderButton({
  label,
  isUp,
  isPicked,
  isBefore,
  onPick,
}: {
  label: string;
  isUp: boolean;
  isPicked: boolean;
  /** whether the arrow goes first, so that the label ends with its numbers */
  isBefore: boolean;
  onPick: () => void;
}) {
  const Arrow = isUp ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onPick}
      className={cn(
        "touchable group/order inline-flex items-center gap-1 align-top transition-colors hover:text-foreground",
        isPicked && "text-foreground",
      )}
    >
      {label}
      <Arrow
        aria-hidden="true"
        className={cn(
          "size-3.5",
          isBefore && "order-first",
          !isPicked &&
            "opacity-0 group-hover/order:opacity-60 group-focus-visible/order:opacity-60",
        )}
      />
    </button>
  );
}

/** Projects below each other, to compare what they are and how much they are used. */
export function ProjectList({
  entries,
  count,
  parts,
  findings,
  sort,
  onSort,
}: {
  /** missing while they load */
  entries?: ProjectEntry[];
  /** how many there will be */
  count: number;
  parts: Parts;
  findings?: Findings;
  sort: Sort;
  onSort: (sort: Sort) => void;
}) {
  const orderedBy = (label: string, by: Sort, numeric = true): Column => {
    const isUp = by === "name";
    return {
      label,
      numeric,
      title: (
        <OrderButton
          label={label}
          isUp={isUp}
          isPicked={sort === by}
          isBefore={numeric}
          onPick={() => onSort(by)}
        />
      ),
      sorted: sort !== by ? undefined : isUp ? "ascending" : "descending",
    };
  };
  const columns: Column[] = [
    orderedBy("Project", "name", false),
    ...(parts.hasTokens ? [{ label: "Tokens", className: TOKENS }] : []),
    ...(parts.hasContracts
      ? [{ label: "Contracts", numeric: true, tight: true }]
      : []),
    ...(parts.hasCalls
      ? [
          {
            ...orderedBy("In use since", "newest"),
            tight: true,
            className: placeOf("since", sort),
          },
          { label: "Trend", tight: true },
          { ...orderedBy("Change", "rising"), tight: true },
          { ...orderedBy("Calls", "used"), tight: true },
        ]
      : []),
  ];
  return (
    <Panel>
      <DataTable columns={columns} stacks>
        {entries === undefined
          ? Array.from({ length: count }, (_, index) => (
              <ProjectRow key={index} parts={parts} sort={sort} />
            ))
          : entries.map((entry) => (
              <ProjectRow
                key={entry.project.id}
                entry={entry}
                parts={parts}
                findings={findings}
                sort={sort}
              />
            ))}
      </DataTable>
    </Panel>
  );
}
