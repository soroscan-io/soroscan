import { useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { LayoutGrid } from "lucide-react";
import { Link, Navigate, useParams } from "react-router";
import { Explanation, PartNotLoaded } from "@/components/explanation";
import { OutsideLink } from "@/components/outside-link";
import { Notice } from "@/components/notice";
import { Columns, Panel } from "@/components/panel";
import {
  ProjectPicture,
  ProjectPictureSkeleton,
} from "@/components/project-picture";
import { UntrustedText } from "@/components/untrusted-text";
import { WebsiteNotice, WithWarning } from "@/components/website";
import { ContractList } from "@/features/contracts/contract-list";
import { CallGrowth } from "@/features/contracts/growth";
import { EntityShell, Facts, ValueBar } from "@/features/entity-shell";
import { Accounts } from "@/features/project/accounts";
import { Calls, FirstPartSkeleton } from "@/features/project/calls";
import { Funding } from "@/features/project/funding";
import { Keeps } from "@/features/project/keeps";
import { linksOf, type ProjectLink } from "@/features/project/links";
import { MoreProjects, MoreProjectsSkeleton } from "@/features/project/more";
import { ProjectStats, ProjectStatsSkeleton } from "@/features/project/stats";
import { Tokens } from "@/features/project/tokens";
import { useKept } from "@/features/project/use-kept";
import { NoProjects } from "@/features/projects/no-projects";
import { useCounted } from "@/features/projects/use-counted";
import { States } from "@/features/state/states";
import { questionsAbout } from "@/lib/ai/questions";
import type { ContractState } from "@/lib/contract-state";
import { identiconFace } from "@/lib/identicon";
import type { ContractUse } from "@/lib/indexer/client";
import {
  labelsQuery,
  listForm,
  useHasProjects,
  useLabels,
  type Labels,
  type Project,
  type ReportedWebsite,
} from "@/lib/labels";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { projectText } from "@/lib/page-texts";
import { BLOCKS, UNKNOWN } from "@/lib/pixel-drawings";
import {
  accountsOf,
  addUp,
  communityAwardsOf,
  contractsOf,
  kindPath,
  kindWord,
  mostCalledFirst,
  projectPath,
} from "@/lib/projects";
import { reportedWebsiteIn } from "@/lib/reported-websites";
import { useSeo } from "@/lib/seo";
import { statesQuery } from "@/lib/state-queries";

/** What it is, with the way to all of those, and where it speaks for itself. */
function Links({ project, links }: { project: Project; links: ProjectLink[] }) {
  const { kind, website } = project;
  return (
    <Facts>
      <Link
        to={kindPath(project)}
        className="text-link transition-colors hover:text-link-hover"
      >
        <span className="flex items-center gap-1.5">
          <LayoutGrid className="size-3.5 shrink-0" aria-hidden="true" />
          <UntrustedText value={kindWord(kind)} maxLength={30} />
        </span>
      </Link>
      {links.map(({ icon: Picture, label, href, place, report }) =>
        report === undefined ? (
          <OutsideLink key={label} href={href}>
            <span className="flex items-center gap-1.5">
              <Picture className="size-3.5 shrink-0" aria-hidden="true" />
              {href === website ? <UntrustedText value={place} /> : label}
            </span>
          </OutsideLink>
        ) : (
          <WithWarning key={label}>
            <UntrustedText value={place} />
          </WithWarning>
        ),
      )}
    </Facts>
  );
}

// shared with the placeholder, so that both are the same list
const CONTRACTS = {
  title: "Contracts",
  hint: "What the project runs on Stellar, the most called first. Each one with the function that was called the most in 7 days, and the change on the week before. A contract that nobody calls directly can still be used by other contracts.",
  hasTrend: true,
  hasWholeNames: true,
  figure: {
    label: "Calls",
    of: ({ calls }: ContractUse) =>
      calls === 0 ? (
        <span className="font-sans text-muted-foreground">none directly</span>
      ) : (
        calls.toLocaleString("en-US")
      ),
    room: "min-w-[11ch]",
  },
  note: { label: "Change", of: CallGrowth },
  atFirst: 10,
};

function Contracts({
  contracts,
  names,
  counts,
  isUncounted,
}: {
  contracts: string[];
  names: Labels["names"];
  /** missing while they load, and where they could not be */
  counts?: ReadonlyMap<string, ContractUse>;
  isUncounted: boolean;
}) {
  const rows = contracts.map((contract) => {
    const { name, tags } = names.get(contract)!;
    return {
      name,
      isOld: tags?.includes("old"),
      ...(counts?.get(contract) ?? { contract }),
    };
  });
  return (
    <ContractList
      {...CONTRACTS}
      hasNumbers={!isUncounted}
      rows={mostCalledFirst(rows)}
    />
  );
}

const NO_STATES = new Map<string, ContractState>();

function NoAddresses({ project: { name } }: { project: Project }) {
  return (
    <Panel title="Contracts and accounts">
      <p className="text-muted-foreground">
        None are known to be its own yet.{" "}
        <OutsideLink href={listForm("correction", { subject: name })}>
          Do you know one?
        </OutsideLink>
      </p>
    </Panel>
  );
}

/** What a warning goes before: a report first, as the worse of the two. */
function noticeFor({ isGone }: Project, reported?: ReportedWebsite): ReactNode {
  if (reported !== undefined) {
    return <WebsiteNotice website={reported} whose="of this project" />;
  }
  return isGone ? (
    <Notice>
      This project is no longer online. An old link to it can lead to somebody
      else.
    </Notice>
  ) : undefined;
}

function KnownProject({
  project,
  names,
  projects,
}: {
  project: Project;
  names: Labels["names"];
  projects: Project[];
}) {
  const { tokens, addresses } = project;
  const awards = communityAwardsOf(project);
  const contracts = useMemo(() => contractsOf(project), [project]);
  const kept = useKept(contracts, names);
  const everyOne = useMemo(
    () =>
      kept.query.isLoading
        ? []
        : [
            ...new Set([
              ...contracts,
              ...kept.figures.map(({ contract }) => contract),
            ]),
          ],
    [contracts, kept.figures, kept.query.isLoading],
  );
  const states = useQuery(statesQuery(ACTIVE_NETWORK, everyOne));
  const isStopped = [...(states.data ?? NO_STATES).values()].some(
    ({ stopped }) => stopped !== undefined,
  );
  const accounts = accountsOf(project, names);
  const { entries, query, isCounting, isUncounted } = useCounted(projects);
  const links = linksOf(project, useLabels());
  const reported = links.find(({ report }) => report !== undefined)?.report;
  const counts = query.data?.contracts;
  const hasContracts = contracts.length > 0;
  const itsOwn = (
    <>
      {addresses.length === 0 && !project.isGone ? (
        <NoAddresses project={project} />
      ) : null}
      {tokens.length > 0 ? <Tokens tokens={tokens} /> : null}
      {accounts.length > 0 ? (
        <Accounts accounts={accounts} names={names} />
      ) : null}
      {awards.length > 0 ? <Funding awards={awards} /> : null}
    </>
  );
  const others = (
    <MoreProjects
      project={project}
      entries={entries!}
      isCounting={isCounting}
    />
  );
  return (
    <EntityShell
      title={<UntrustedText value={project.name} maxLength={60} />}
      picture={(size, squares) => (
        <ProjectPicture project={project} size={size} face={squares} />
      )}
      art={identiconFace(addresses[0] ?? "") ?? undefined}
      hasWarning={reported !== undefined}
      about={
        <>
          <p className="text-pretty text-muted-foreground">
            <UntrustedText value={project.about} />
          </p>
          <Links project={project} links={links} />
        </>
      }
      notice={noticeFor(project, reported)}
      questions={questionsAbout({ kind: "project", isStopped })}
      stats={
        // the list of tokens right below would say the same as their number
        hasContracts ? (
          <ProjectStats
            contracts={contracts.length}
            tokens={tokens}
            kept={kept}
            use={counts && addUp(contracts, counts)}
            isFailed={isUncounted}
          />
        ) : undefined
      }
    >
      {hasContracts ? (
        <States value={states.data ?? NO_STATES}>
          {isUncounted ? (
            <PartNotLoaded what="how often it is used" query={query} />
          ) : null}
          <Columns aside={others}>
            <Keeps kept={kept} names={names} />
            {/* nothing to read goes below what is still to come */}
            {isUncounted ? null : (
              <Calls contracts={kept.isHolding ? [] : contracts} />
            )}
            <Contracts
              contracts={contracts}
              names={names}
              counts={kept.isHolding ? undefined : counts}
              isUncounted={isUncounted}
            />
            {states.isLoadingError ? (
              <PartNotLoaded what="whether anything is paused" query={states} />
            ) : null}
            {itsOwn}
          </Columns>
        </States>
      ) : (
        // too little to stand beside a column of others
        <>
          {itsOwn}
          {others}
        </>
      )}
      <p className="text-muted-foreground">
        Something is wrong?{" "}
        <OutsideLink href={listForm("correction", { subject: project.name })}>
          Tell us
        </OutsideLink>
      </p>
    </EntityShell>
  );
}

function ProjectSkeleton() {
  return (
    <EntityShell
      title={
        <>
          <span className="sr-only">Project</span>
          <ValueBar className="h-8 w-44" />
        </>
      }
      picture={(size) => <ProjectPictureSkeleton size={size} />}
      about={
        <>
          <div>
            <ValueBar className="h-4 w-full max-w-md" />
            {/* most sentences take two lines on a phone */}
            <div className="sm:hidden">
              <ValueBar className="h-4 w-1/2" />
            </div>
          </div>
          <ValueBar className="h-4 w-full max-w-72" />
        </>
      }
      questions={[]}
      stats={<ProjectStatsSkeleton />}
    >
      <Columns aside={<MoreProjectsSkeleton />}>
        <FirstPartSkeleton />
        <ContractList {...CONTRACTS} />
      </Columns>
    </EntityShell>
  );
}

function UnknownProject({ id }: { id: string }) {
  const website = reportedWebsiteIn(useLabels(), id);
  return (
    <EntityShell
      title="Unknown project"
      art={UNKNOWN}
      identifier={
        <UntrustedText
          value={id}
          maxLength={60}
          className="font-mono text-muted-foreground"
        />
      }
      notice={website && <WebsiteNotice website={website} />}
    >
      <Explanation
        title="This project is not in the list"
        next={
          <p className="flex flex-wrap gap-x-6 gap-y-1">
            <Link
              to={appPath("/projects")}
              className="text-link transition-colors hover:text-link-hover"
            >
              See all projects
            </Link>
            <OutsideLink href={listForm("project")}>Suggest it</OutsideLink>
          </p>
        }
      >
        <p>
          Soroscan shows the projects of its public list. If you typed the
          address of this page, check it for a mistake. If the project is
          missing, you can suggest it.
        </p>
      </Explanation>
    </EntityShell>
  );
}

/** For an address that takes the list for one of its projects, or back. */
export function MeantProject() {
  const { id } = useParams();
  return (
    <Navigate
      to={id === undefined ? appPath("/projects") : projectPath({ id })}
      replace
    />
  );
}

/** Everything known about one project: who it is, and what is its own. */
export function ProjectPage() {
  const { id = "" } = useParams();
  const labels = useQuery(labelsQuery(ACTIVE_NETWORK));
  const hasProjects = useHasProjects();
  const { names, projects } = labels.data ?? {};
  const all = useMemo(() => projects && [...projects.values()], [projects]);
  const project = projects?.get(id);
  useSeo({
    ...projectText(project),
    noindex: !hasProjects || (projects !== undefined && project === undefined),
  });
  if (!hasProjects || labels.isError) {
    return (
      <EntityShell
        title="Project"
        art={{ rows: BLOCKS, className: "text-chart" }}
      >
        <NoProjects labels={labels} />
      </EntityShell>
    );
  }
  if (names === undefined || projects === undefined || all === undefined) {
    return <ProjectSkeleton />;
  }
  if (project === undefined) {
    const meant = projects.get(id.toLowerCase());
    return meant ? (
      <Navigate to={projectPath(meant)} replace />
    ) : (
      <UnknownProject id={id} />
    );
  }
  return (
    <KnownProject key={id} project={project} names={names} projects={all} />
  );
}
