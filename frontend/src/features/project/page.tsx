import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useParams } from "react-router";
import { Explanation, PartNotLoaded } from "@/components/explanation";
import { OutsideLink } from "@/components/outside-link";
import { Columns } from "@/components/panel";
import {
  ProjectPicture,
  ProjectPictureSkeleton,
} from "@/components/project-picture";
import { UntrustedText } from "@/components/untrusted-text";
import { ContractList } from "@/features/contracts/contract-list";
import { CallGrowth } from "@/features/contracts/growth";
import { EntityShell, ValueBar } from "@/features/entity-shell";
import { AboutProject, AboutProjectSkeleton } from "@/features/project/about";
import { Accounts } from "@/features/project/accounts";
import { linksOf } from "@/features/project/links";
import { ProjectStats, ProjectStatsSkeleton } from "@/features/project/stats";
import { Tokens } from "@/features/project/tokens";
import { NoProjects } from "@/features/projects/no-projects";
import { sanitizeChainText } from "@/lib/format";
import { identiconFace } from "@/lib/identicon";
import type { ContractUse } from "@/lib/indexer/client";
import {
  labelsQuery,
  listForm,
  useHasProjects,
  type Labels,
  type Project,
} from "@/lib/labels";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { BLOCKS, UNKNOWN } from "@/lib/pixel-drawings";
import {
  accountsOf,
  addUp,
  contractsOf,
  mostCalledFirst,
  projectPath,
} from "@/lib/projects";
import { contractCountsQuery } from "@/lib/queries";
import { useSeo } from "@/lib/seo";

/** Whoever comes from the page with all projects brings the counts along. */
function useCounts(contracts: string[], projects: Project[]) {
  const client = useQueryClient();
  const { queryKey } = contractCountsQuery(
    ACTIVE_NETWORK,
    projects.flatMap(contractsOf),
  );
  return useQuery({
    ...contractCountsQuery(ACTIVE_NETWORK, contracts),
    initialData: () => {
      const all = client.getQueryData(queryKey);
      return (
        all &&
        new Map(contracts.map((contract) => [contract, all.get(contract)!]))
      );
    },
    initialDataUpdatedAt: () => client.getQueryState(queryKey)?.dataUpdatedAt,
  });
}

function Links({ project }: { project: Project }) {
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1">
      {linksOf(project).map(({ icon: Picture, label, href, place }) => (
        <OutsideLink key={label} href={href}>
          <span className="flex items-center gap-1.5">
            <Picture className="size-3.5 shrink-0" aria-hidden="true" />
            {href === project.website ? <UntrustedText value={place} /> : label}
          </span>
        </OutsideLink>
      ))}
    </p>
  );
}

// shared with the placeholder, so that both are the same list
const CONTRACTS = {
  title: "Contracts",
  hint: "What the project runs on Stellar, the most called first. Each one with the function that was called the most in 7 days, and the change on the week before.",
  hasTrend: true,
  hasWholeNames: true,
  figure: {
    label: "Calls",
    of: ({ calls }: ContractUse) => calls.toLocaleString("en-US"),
    room: "min-w-[9ch]",
  },
  note: { label: "Change", of: CallGrowth },
  atFirst: 10,
};

function KnownProject({
  project,
  names,
  projects,
}: {
  project: Project;
  names: Labels["names"];
  projects: Project[];
}) {
  const { tokens } = project;
  const contracts = contractsOf(project);
  const accounts = accountsOf(project, names);
  const counts = useCounts(contracts, projects);
  const hasContracts = contracts.length > 0;
  return (
    <EntityShell
      title={<UntrustedText value={project.name} maxLength={60} />}
      picture={(size, squares) => (
        <ProjectPicture project={project} size={size} face={squares} />
      )}
      art={identiconFace(project.addresses[0]) ?? undefined}
      summary={
        <>
          <p className="text-pretty text-muted-foreground">
            <UntrustedText value={project.about} />
          </p>
          <Links project={project} />
        </>
      }
      stats={
        // the list of tokens right below would say the same as their number
        hasContracts ? (
          <ProjectStats
            contracts={contracts.length}
            tokens={tokens}
            use={counts.data && addUp(contracts, counts.data)}
            isFailed={counts.isError}
          />
        ) : undefined
      }
    >
      {counts.isError ? (
        <PartNotLoaded what="how often it is used" query={counts} />
      ) : null}
      <Columns aside={<AboutProject project={project} />}>
        {hasContracts ? (
          <ContractList
            {...CONTRACTS}
            hasNumbers={!counts.isError}
            rows={mostCalledFirst(
              contracts.map((contract) => ({
                name: names.get(contract)!.name,
                ...(counts.data?.get(contract) ?? { contract }),
              })),
            )}
          />
        ) : null}
        {tokens.length > 0 ? <Tokens tokens={tokens} /> : null}
        {accounts.length > 0 ? (
          <Accounts accounts={accounts} names={names} />
        ) : null}
      </Columns>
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
      summary={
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
      stats={<ProjectStatsSkeleton />}
    >
      <Columns aside={<AboutProjectSkeleton />}>
        <ContractList {...CONTRACTS} />
      </Columns>
    </EntityShell>
  );
}

function UnknownProject({ id }: { id: string }) {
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
  const project = projects?.get(id);
  useSeo({
    title: project
      ? `${sanitizeChainText(project.name)} on Stellar - Soroscan`
      : "Project - Soroscan",
    description:
      project &&
      `${sanitizeChainText(project.about)} What belongs to it on Stellar, and how much it is used.`,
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
  if (names === undefined || projects === undefined) {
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
    <KnownProject
      key={id}
      project={project}
      names={names}
      projects={[...projects.values()]}
    />
  );
}
