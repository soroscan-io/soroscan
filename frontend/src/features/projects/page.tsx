import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { PartNotLoaded } from "@/components/explanation";
import { Notice } from "@/components/notice";
import { OutsideLink } from "@/components/outside-link";
import { UntrustedText } from "@/components/untrusted-text";
import { WEEK_HINT } from "@/features/contracts/growth";
import { EntityShell } from "@/features/entity-shell";
import { useTabParam } from "@/features/entity-tabs";
import { LogoWall } from "@/features/projects/logo-wall";
import { NoProjects } from "@/features/projects/no-projects";
import { NothingFound } from "@/features/projects/nothing-found";
import { Overview } from "@/features/projects/overview";
import { Part } from "@/features/projects/part";
import { ProjectList, type Parts } from "@/features/projects/project-list";
import { Tiles } from "@/features/projects/tiles";
import { Toolbar } from "@/features/projects/toolbar";
import { useChoices, type Finder } from "@/features/projects/use-choices";
import { useFound, type Found } from "@/features/projects/use-found";
import { Warnings } from "@/features/projects/warnings";
import { count } from "@/lib/flow/text";
import {
  labelsQuery,
  listForm,
  NO_LABELS,
  useHasProjects,
  type Labels,
  type Project,
} from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { BLOCKS, type Art } from "@/lib/pixel-drawings";
import { inWords, isSearch, sortOf } from "@/lib/project-choices";
import { obstacleFor, titleOf } from "@/lib/project-obstacle";
import type { ProjectEntry } from "@/lib/project-order";
import {
  GROUPS,
  groupsOf,
  isIn,
  projectPath,
  type ProjectGroup,
} from "@/lib/projects";
import { explain, type Problem } from "@/lib/search-problem";
import { useSeo } from "@/lib/seo";

const TITLE = "Projects";
const ART: Art = { rows: BLOCKS, className: "text-chart" };
const MANY = 12;
const WORTH_HINT =
  "About how much the contracts of each project keep for others, in dollars, as far as they say so and their tokens have a price. The page of a project tells how that is counted.";

function Summary({ group }: { group: ProjectGroup }) {
  return (
    // the tabs below stay where they are, however long the sentence is
    <p className="text-pretty text-muted-foreground max-sm:min-h-[2lh]">
      {group.about}
    </p>
  );
}

/** A group, and how many of its projects are left. */
function TabLabel({
  title,
  left,
  total = 0,
}: {
  title: string;
  /** missing while they load */
  left?: number;
  total?: number;
}) {
  return (
    <>
      {title}{" "}
      <span
        // on a phone they would push the tabs onto a third line
        className="text-start text-xs opacity-70 max-sm:hidden"
        // no tab moves when its number arrives, or gets shorter
        style={{ minWidth: `${String(Math.max(total, 10)).length}ch` }}
      >
        {left}
      </span>
    </>
  );
}

function Suggestions({
  words,
  onChoose,
}: {
  words: string[];
  onChoose: (text: string) => void;
}) {
  return (
    <p className="flex flex-wrap gap-x-3.5 gap-y-1 text-muted-foreground">
      Try
      {words.map((text) => (
        <button
          key={text}
          type="button"
          onClick={() => onChoose(text)}
          // one line, also on the smallest phone
          className="touchable text-link transition-colors last:max-[22rem]:hidden hover:text-link-hover"
        >
          {text}
        </button>
      ))}
    </p>
  );
}

function Removed({ problem }: { problem: Problem }) {
  const { title, text } = explain(problem);
  return (
    <div role="alert">
      <Notice>
        <span className="block font-medium">{title}</span>
        {text}
      </Notice>
    </div>
  );
}

/** Why these ones, and why in this order. */
function Reason({
  found: { choices, corrected, findings },
  left,
}: {
  found: Found;
  left?: number;
}) {
  if (corrected !== undefined) {
    return (
      <>
        For{" "}
        <UntrustedText
          value={corrected}
          className="font-medium text-foreground"
        />
        , because nothing matches what you typed.
      </>
    );
  }
  return findings?.isWhole === false
    ? `${left === 1 ? "It has" : "They have"} some of these words, none has all.`
    : inWords(choices);
}

/** Those of a group, in the same order. */
function within(group: ProjectGroup, entries?: ProjectEntry[]) {
  return entries?.filter(({ project }) => isIn(group, project));
}

/** Its kind says nothing about a project where all are of the same. */
function hasKinds({ kinds }: ProjectGroup): boolean {
  return kinds?.length !== 1;
}

/** What a list of a group shows, which is what any of its projects has. */
function partsOf(
  entries: ProjectEntry[] | undefined,
  { isUncounted, isValuing }: Found,
  group: ProjectGroup,
): Parts {
  const has = (isMet: (entry: ProjectEntry) => boolean) =>
    entries === undefined || entries.some(isMet);
  const hasContracts = has(({ contracts }) => contracts > 0);
  return {
    hasKinds: hasKinds(group),
    hasTokens: has(({ project }) => project.tokens.length > 0),
    hasContracts,
    hasCalls: hasContracts && !isUncounted,
    hasWorth:
      hasContracts && (isValuing || has(({ worth }) => worth !== undefined)),
  };
}

/** Leads to the open tab whoever came there from further down. */
function useLedTo(tab: string) {
  const isLed = useRef(false);
  useEffect(() => {
    if (isLed.current) {
      isLed.current = false;
      window.scrollTo({ top: 0 });
      document
        .querySelector<HTMLElement>("[role=tab][aria-selected=true]")
        ?.focus({ preventScroll: true });
    }
  }, [tab]);
  return () => {
    isLed.current = true;
  };
}

interface FindingProps {
  /** the one that has them all goes first */
  groups: ProjectGroup[];
  group: ProjectGroup;
  onTab: (tab: string) => void;
}

/** What to know about what somebody typed, or else what to try. */
function Answer({
  finder,
  found: { text, isUndecided },
  groups: [all],
  group,
}: Omit<FindingProps, "onTab"> & { finder: Finder; found: Found }) {
  if (finder.removed !== undefined) {
    return <Removed problem={finder.removed} />;
  }
  const isSettled =
    isSearch({ text }) ||
    group.words.length === 0 ||
    (group === all && !isUndecided);
  return (
    <>
      <Warnings text={text} />
      {isSettled ? null : (
        <Suggestions
          words={group.words}
          onChoose={(word) => finder.choose({ text: word })}
        />
      )}
    </>
  );
}

/** The projects that are left, or what to do where there are none. */
function Shown({
  finder,
  found,
  groups: [all, ...others],
  group,
  onTab,
}: FindingProps & { finder: Finder; found: Found }) {
  const onLeadOn = useLedTo(group.tab);
  const { choices, text, findings, entries, isCounting, isUncounted } = found;
  const ordered = within(group, found.ordered);
  const isList = choices.view === "list";
  const isOverview = found.isUndecided && group === all && !isList;
  const obstacle =
    ordered?.length === 0
      ? obstacleFor(
          text,
          found.ordered!.length,
          found.leftWith({ filters: [] })!.length,
        )
      : undefined;
  const left = within(group, found.left)?.length;
  const sort = sortOf(choices);
  const title =
    obstacle !== undefined
      ? titleOf(obstacle, group.title)
      : left === undefined
        ? undefined
        : count(left, "project");
  const reason = obstacle ? undefined : <Reason found={found} left={left} />;
  return (
    <>
      {/* only what is there before its words is read out when they change */}
      <p role="status" className="sr-only">
        {isOverview || title === undefined ? null : (
          <>
            {title}. {reason}
          </>
        )}
      </p>
      {isOverview ? (
        <Overview
          groups={others}
          entries={entries}
          isCounting={isCounting}
          isUncounted={isUncounted}
          onLeadOn={onLeadOn}
        />
      ) : (
        <Part
          title={title}
          hint={
            obstacle ? undefined : sort === "value" ? WORTH_HINT : WEEK_HINT
          }
          about={reason}
          isWide={isList && obstacle === undefined}
        >
          {obstacle !== undefined ? (
            <NothingFound
              obstacle={obstacle}
              onEverywhere={() => onTab(all.tab)}
              onUnfilter={() => finder.choose({ filters: [] })}
              onClear={() => finder.type("")}
            />
          ) : isList ? (
            <ProjectList
              entries={ordered}
              count={left ?? MANY}
              parts={partsOf(within(group, entries), found, group)}
              isValuing={found.isValuing}
              findings={findings}
              sort={sort}
              onSort={(by) => finder.choose({ sort: by })}
            />
          ) : (
            <Tiles
              entries={ordered}
              count={left ?? MANY}
              hasKinds={hasKinds(group)}
              isCounting={isCounting}
              findings={findings}
              hasFirst={isSearch({ text })}
              note={
                sort === "newest"
                  ? "start"
                  : sort === "value"
                    ? "worth"
                    : "change"
              }
            />
          )}
        </Part>
      )}
    </>
  );
}

/** All that the list has, to look around in and to search. */
function Finding({
  projects,
  names,
  ...props
}: FindingProps & {
  /** missing while they load */
  projects?: Project[];
  names: Labels["names"];
}) {
  const { groups, group } = props;
  const navigate = useNavigate();
  const finder = useChoices();
  const found = useFound(finder.choices, names, projects);
  const { choices, entries, left, isUncounted } = found;

  function openFirst() {
    // what is shown can still be behind what is typed
    const [first] = within(group, found.leftWith({})) ?? [];
    if (isSearch(choices) && first !== undefined) {
      finder.keep();
      void navigate(projectPath(first.project));
    }
  }

  return (
    <EntityShell
      title={TITLE}
      art={ART}
      wall={projects && <LogoWall projects={projects} />}
      about={<Summary group={group} />}
      tabs={groups.map((one) => ({
        value: one.tab,
        label: (
          <TabLabel
            title={one.title}
            left={within(one, left)?.length}
            total={within(one, entries)?.length}
          />
        ),
      }))}
      tabsAreSteps
    >
      <div className="group/finder flex flex-col gap-8">
        <Toolbar
          finder={{ ...finder, choices }}
          total={projects?.length}
          isUncounted={isUncounted}
          isUnvalued={found.isUnvalued}
          countWith={(filters) =>
            within(group, found.leftWith({ filters }))?.length
          }
          onEnter={openFirst}
        >
          <Answer finder={finder} found={found} groups={groups} group={group} />
        </Toolbar>
        {isUncounted ? (
          <PartNotLoaded what="how often they are used" query={found.query} />
        ) : null}
        <Shown finder={finder} found={found} {...props} />
        <p className="text-muted-foreground">
          Is a project missing?{" "}
          <OutsideLink href={listForm("project")}>Suggest it</OutsideLink>
        </p>
      </div>
    </EntityShell>
  );
}

/** Who builds on Stellar, sorted by what they offer. */
export function ProjectsPage() {
  const labels = useQuery(labelsQuery(ACTIVE_NETWORK));
  const hasProjects = useHasProjects();
  const { names, projects: byId } = labels.data ?? NO_LABELS;
  const projects = useMemo(() => byId && [...byId.values()], [byId]);
  const groups = projects === undefined ? GROUPS : groupsOf(projects);
  const [tab, openTab] = useTabParam(
    groups.map((one) => one.tab),
    true,
  );
  const group = groups.find((one) => one.tab === tab)!;
  useSeo({
    ...group.seo,
    search: group === groups[0] ? "" : `?tab=${tab}`,
    noindex: !hasProjects,
  });
  return hasProjects && !labels.isError ? (
    <Finding
      groups={groups}
      group={group}
      onTab={openTab}
      projects={projects}
      names={names}
    />
  ) : (
    <EntityShell title={TITLE} art={ART} about={<Summary group={group} />}>
      <NoProjects labels={labels} />
    </EntityShell>
  );
}
