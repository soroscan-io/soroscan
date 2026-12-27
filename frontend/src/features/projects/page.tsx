import { useQuery } from "@tanstack/react-query";
import { PartNotLoaded } from "@/components/explanation";
import { OutsideLink } from "@/components/outside-link";
import { Stat, StatRow, StatSkeleton } from "@/components/stat";
import { EntityShell } from "@/features/entity-shell";
import { useTabParam } from "@/features/entity-tabs";
import { CallsStat } from "@/features/projects/calls-stat";
import { NoProjects } from "@/features/projects/no-projects";
import { ProjectList } from "@/features/projects/project-list";
import {
  labelsQuery,
  listForm,
  useHasProjects,
  type Project,
} from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { BLOCKS, type Art } from "@/lib/pixel-drawings";
import {
  addUp,
  contractsOf,
  GROUPS,
  groupsOf,
  isIn,
  mostCalledFirst,
  type ProjectGroup,
} from "@/lib/projects";
import { contractCountsQuery } from "@/lib/queries";
import { useSeo } from "@/lib/seo";

const ART: Art = { rows: BLOCKS, className: "text-chart" };

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  projects: { index: 0, label: "Projects" },
  contracts: { index: 1, label: "Contracts" },
  tokens: { index: 2, label: "Tokens" },
};

function Group({
  group,
  projects,
}: {
  group: ProjectGroup;
  /** all of them, also those of other groups; missing while they load */
  projects?: Project[];
}) {
  // asked for at once, so that the next tab has nothing to wait for
  const counts = useQuery({
    ...contractCountsQuery(
      ACTIVE_NETWORK,
      (projects ?? []).flatMap(contractsOf),
    ),
    enabled: projects !== undefined,
  });
  const shown = projects?.filter((project) => isIn(group, project));
  const contracts = shown?.flatMap(contractsOf);
  const tokens = shown?.flatMap((project) => project.tokens);
  const hasContracts = contracts?.length !== 0;
  const hasTokens = tokens?.length !== 0;
  const hasCalls = hasContracts && !counts.isError;
  const entries = shown?.map((project) => {
    const own = contractsOf(project);
    const use = counts.data && addUp(own, counts.data);
    return {
      name: project.name,
      calls: use?.calls,
      project,
      contracts: own.length,
      use,
    };
  });
  return (
    <>
      <StatRow className="sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none">
        {shown === undefined ? (
          <>
            <StatSkeleton {...STAT.projects} lines={0} />
            <StatSkeleton {...STAT.contracts} />
            <StatSkeleton {...STAT.tokens} lines={0} />
          </>
        ) : (
          <>
            <Stat {...STAT.projects} value={shown.length} />
            {hasContracts ? (
              <Stat
                {...STAT.contracts}
                value={contracts?.length}
                sub="with a name"
              />
            ) : null}
            {hasTokens ? (
              <Stat {...STAT.tokens} value={tokens?.length} />
            ) : null}
          </>
        )}
        {hasCalls ? (
          <CallsStat
            index={3}
            use={contracts && counts.data && addUp(contracts, counts.data)}
          />
        ) : null}
      </StatRow>
      {hasContracts && counts.isError ? (
        <PartNotLoaded what="how often they are used" query={counts} />
      ) : null}
      <ProjectList
        entries={entries && mostCalledFirst(entries)}
        parts={{
          hasKinds: group.kinds?.length !== 1,
          hasTokens,
          hasContracts,
          hasCalls,
        }}
      />
      <p className="text-muted-foreground">
        Is a project missing?{" "}
        <OutsideLink href={listForm("project")}>Suggest it</OutsideLink>
      </p>
    </>
  );
}

/** Who builds on Stellar, sorted by what they offer. */
export function ProjectsPage() {
  const labels = useQuery(labelsQuery(ACTIVE_NETWORK));
  const hasProjects = useHasProjects();
  const projects = labels.data?.projects && [...labels.data.projects.values()];
  const groups = projects === undefined ? GROUPS : groupsOf(projects);
  const [tab] = useTabParam(groups.map((group) => group.tab));
  const group = groups.find((one) => one.tab === tab)!;
  useSeo({
    ...group.seo,
    search: group === groups[0] ? "" : `?tab=${tab}`,
    noindex: !hasProjects,
  });
  const isListed = hasProjects && !labels.isError;
  return (
    <EntityShell
      title="Projects"
      art={ART}
      summary={
        // the tabs below stay where they are, however long the sentence is
        <p className="text-pretty text-muted-foreground max-sm:min-h-[2lh]">
          {group.about}
        </p>
      }
      tabs={
        isListed
          ? groups.map(({ tab: value, title: label }) => ({ value, label }))
          : undefined
      }
    >
      {isListed ? (
        <Group group={group} projects={projects} />
      ) : (
        <NoProjects labels={labels} />
      )}
    </EntityShell>
  );
}
