import { queryOptions, useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { fetchJsonWithFailover, UpstreamError } from "@/lib/failover";
import type { AssetRef } from "@/lib/horizon/client";
import { resolveMuxed } from "@/lib/muxed";
import { ACTIVE_NETWORK, NETWORKS, type NetworkId } from "@/lib/network";
import { readId } from "@/lib/search";

/** Where everybody can suggest a name or report an address. */
export const LABELS_REPO = "https://github.com/soroscan-io/directory";

/** The form for it there, with what is known already filled in. */
export function listForm(
  form: "name" | "report" | "correction" | "project",
  about?: {
    subject: string;
    /** left out for a project, which goes by its name there */
    address?: string;
  },
): string {
  const fields = new URLSearchParams({ template: `${form}.yml` });
  if (about !== undefined) {
    const { subject, address = subject } = about;
    fields.set("title", `${form}: ${subject}`);
    fields.set("address", address);
  }
  return `${LABELS_REPO}/issues/new?${fields}`;
}

// what an address is for
const ROLES = [
  "bridge",
  "factory",
  "governance",
  "issuer",
  "market",
  "oracle",
  "pool",
  "router",
  "staking",
  "strategy",
  "token",
  "treasury",
  "vault",
] as const;

// what to know before using one
const NOTES = ["old", "do-not-use", "memo-required"] as const;

type Role = (typeof ROLES)[number];

/** What else the list says about an address, as far as this site knows it. */
export type Tag = Role | (typeof NOTES)[number];

export interface KnownName {
  name: string;
  /** for example "exchange" or "issuer" */
  kind: string;
  /** the page that proves the name */
  source: string;
  /** the id of the project it belongs to, always one of the same list */
  project?: string;
  /** what describes it best first */
  tags?: Tag[];
}

export interface Report {
  /** what happened, in a sentence or two */
  note: string;
  /** the page with the evidence */
  source: string;
}

/** A report about a website, which goes for everything below it too. */
export interface ReportedWebsite extends Report {
  /** its name on the list, such as example.com */
  domain: string;
}

/** A token that somebody issued, which is every one but XLM. */
export type IssuedToken = Required<AssetRef>;

interface ProjectToken extends IssuedToken {
  /** only when it looks different from its project and its issuer has none */
  logo?: string;
}

/** Money that a program for builders gave a project. */
export interface Award {
  /** for example "scf-build"; the list can be ahead of those this site knows */
  program: string;
  /** a number such as "#44", or a time such as "Q4 2026" */
  round: string;
  /** the page of the program that says so */
  source: string;
}

/** Who builds something on Stellar, and what is known to be theirs. */
export interface Project {
  /** its name in the address of its page */
  id: string;
  name: string;
  /** for example "defi"; the list can be ahead of the kinds this site knows */
  kind: string;
  /** what it does, in one sentence */
  about: string;
  /** a picture from the place of the list itself */
  logo?: string;
  website?: string;
  docs?: string;
  sourceCode?: string;
  /** the main one first */
  tokens: ProjectToken[];
  /** in the order of the list; none as long as nobody could prove one */
  addresses: string[];
  /** missing when it is not known to have any */
  funding?: Award[];
  /** nobody can use it anymore, as far as its website tells */
  isGone?: boolean;
}

/** Soroscan's public list of known names, projects, and what was reported. */
export interface Labels {
  names: ReadonlyMap<string, KnownName>;
  /** by the address */
  reports: ReadonlyMap<string, Report>;
  /** by the name of the website; missing when the list has none */
  domains?: ReadonlyMap<string, Report>;
  /** by their id; missing when the list has none */
  projects?: ReadonlyMap<string, Project>;
}

export const NO_LABELS: Labels = { names: new Map(), reports: new Map() };

// another kind of link can run a script
function isLink(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("https://") &&
    URL.canParse(value)
  );
}

/** Only these fields are sure to be text, the rest can be anything. */
type Entry<Field extends string> = Record<Field | "source", string> &
  Record<string, unknown>;

/** The entries that are complete, by what each of them is about. */
function entriesBy<Field extends string>(
  key: "address" | "domain",
  entries: unknown[],
  fields: Field[],
) {
  const found = new Map<string, Entry<Field>>();
  for (const entry of entries) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const isComplete = [key, ...fields].every(
      (field) => typeof record[field] === "string",
    );
    if (isComplete && isLink(record.source)) {
      const { [key]: subject, ...rest } = record as Entry<Field | typeof key>;
      found.set(subject, rest as Entry<Field>);
    }
  }
  return found;
}

const PROJECT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LONGEST_ID = 40;

export function isProjectId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= LONGEST_ID &&
    PROJECT_ID.test(value)
  );
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isAddress(text: string): boolean {
  const type = readId(text)?.type;
  return type === "account" || type === "contract";
}

/** The addresses of each project, which the list keeps with their names. */
function addressesByProject(
  names: ReadonlyMap<string, Record<string, unknown>>,
): Map<unknown, string[]> {
  const byProject = new Map<unknown, string[]>();
  for (const [address, { project }] of names) {
    if (project === undefined || !isAddress(address)) {
      continue;
    }
    const known = byProject.get(project);
    if (known === undefined) {
      byProject.set(project, [address]);
    } else {
      known.push(address);
    }
  }
  return byProject;
}

/** Nobody but the place of the list learns who looks at a picture. */
function readLogo(value: unknown, labelUrls: string[]): string | undefined {
  // read by the browser first, because dots in it can lead out of that place
  const link = isLink(value) ? new URL(value).href : "";
  return labelUrls.some((url) => link.startsWith(`${url}/`)) ? link : undefined;
}

/** The tokens that one of the project's own addresses issues, each once. */
function tokensOf(
  { tokens, token_logos }: Record<string, unknown>,
  addresses: string[],
  labelUrls: string[],
): ProjectToken[] {
  if (!Array.isArray(tokens)) {
    return [];
  }
  const logos = new Map(Object.entries(token_logos ?? {}));
  return [...new Set(tokens)].flatMap((entry) => {
    const found = typeof entry === "string" ? readId(entry) : undefined;
    if (found?.type !== "asset") {
      return [];
    }
    const [code, issuer] = found.value.split("-");
    const logo = readLogo(logos.get(found.value), labelUrls);
    return addresses.includes(issuer)
      ? [{ code, issuer, ...(logo !== undefined && { logo }) }]
      : [];
  });
}

function readFunding(value: unknown): Award[] | undefined {
  const awards = (Array.isArray(value) ? value : []).flatMap((entry) => {
    const { program, round, source } = (entry ?? {}) as Record<string, unknown>;
    return isText(program) && isText(round) && isLink(source)
      ? [{ program, round, source }]
      : [];
  });
  return awards.length === 0 ? undefined : awards;
}

/** A link or a token that is not what it should be is left out alone. */
function readProject(
  entry: unknown,
  byProject: ReadonlyMap<unknown, string[]>,
  labelUrls: string[],
): Project | undefined {
  const record = (entry ?? {}) as Record<string, unknown>;
  const { id, name, kind, about, website, docs } = record;
  const addresses = byProject.get(id) ?? [];
  const funding = readFunding(record.funding);
  if (
    !isProjectId(id) ||
    !isText(name) ||
    !isText(kind) ||
    !isText(about) ||
    // one of the two has to show that it is real
    (addresses.length === 0 && funding === undefined)
  ) {
    return undefined;
  }
  return {
    id,
    name,
    kind,
    about,
    logo: readLogo(record.logo, labelUrls),
    website: isLink(website) ? website : undefined,
    docs: isLink(docs) ? docs : undefined,
    sourceCode: isLink(record.source_code) ? record.source_code : undefined,
    tokens: tokensOf(record, addresses, labelUrls),
    addresses,
    funding,
    isGone: record.gone === true || undefined,
  };
}

function projectsById(
  entries: unknown,
  names: ReadonlyMap<string, Record<string, unknown>>,
  labelUrls: string[],
): Map<string, Project> {
  const byProject = addressesByProject(names);
  const projects = (Array.isArray(entries) ? entries : [])
    .map((entry) => readProject(entry, byProject, labelUrls))
    .filter((project) => project !== undefined);
  return new Map(projects.map((project) => [project.id, project]));
}

function isRole(value: unknown): value is Role {
  return ROLES.some((role) => role === value);
}

function isTag(value: unknown): value is Tag {
  return isRole(value) || NOTES.some((note) => note === value);
}

function readName(
  { name, kind, source, project, tags }: Entry<"name" | "kind">,
  projects: ReadonlyMap<string, Project>,
): KnownName {
  return {
    name,
    kind,
    source,
    project:
      typeof project === "string" && projects.has(project)
        ? project
        : undefined,
    tags: Array.isArray(tags) ? tags.filter(isTag) : undefined,
  };
}

// they say that somebody runs it, but not what it is
const VAGUE_KINDS = ["protocol", "service"];

/** What stands behind an address, in one word, when that is known. */
export function kindOf(address: string, known?: KnownName): string | undefined {
  if (known === undefined) {
    return address.startsWith("C") ? "Contract" : undefined;
  }
  const { kind, tags = [] } = known;
  const word = (VAGUE_KINDS.includes(kind) && tags.find(isRole)) || kind;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Reads the whole list, so nobody learns which addresses are looked up. */
export async function fetchLabels(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<Labels> {
  const { labelUrls } = NETWORKS[network];
  if (labelUrls.length === 0) {
    return NO_LABELS;
  }
  const { ok, status, body } = await fetchJsonWithFailover<{
    names?: unknown;
    reports?: unknown;
    domains?: unknown;
    projects?: unknown;
  }>(labelUrls, "/labels.json", undefined, signal);
  if (!ok || !Array.isArray(body.names) || !Array.isArray(body.reports)) {
    throw new UpstreamError(`labels ${status}`, status);
  }
  const named = entriesBy("address", body.names, ["name", "kind"]);
  const projects = projectsById(body.projects, named, labelUrls);
  return {
    names: new Map(
      [...named].map(([address, entry]) => [
        address,
        readName(entry, projects),
      ]),
    ),
    reports: entriesBy("address", body.reports, ["note"]),
    domains: Array.isArray(body.domains)
      ? entriesBy("domain", body.domains, ["note"])
      : undefined,
    projects: projects.size === 0 ? undefined : projects,
  };
}

export function labelsQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "labels"],
    queryFn: ({ signal }) => fetchLabels(network, signal),
    staleTime: 60 * 60 * 1000,
  });
}

/** Whether there is a list for a network at all. */
export function hasLabels(network: NetworkId): boolean {
  return NETWORKS[network].labelUrls.length > 0;
}

/** The list for the active network; empty until it has loaded. */
export function useLabels(): Labels {
  return useQuery(labelsQuery(ACTIVE_NETWORK)).data ?? NO_LABELS;
}

/**
 * Whether there are projects to lead to. Until the list has loaded there are,
 * because a link that comes later would move what stands beside it.
 */
export function useHasProjects(): boolean {
  const { data } = useQuery(labelsQuery(ACTIVE_NETWORK));
  return (
    hasLabels(ACTIVE_NETWORK) &&
    (data === undefined || data.projects !== undefined)
  );
}

/** What the list says about one address. */
export interface Mark {
  known?: KnownName;
  report?: Report;
}

export function markOf({ names, reports }: Labels, address: string): Mark {
  // an M address is one of many for the same account
  const account = resolveMuxed(address)?.base ?? address;
  return { known: names.get(account), report: reports.get(account) };
}

/** Why to stay away from an address: others say so, or its own project does. */
export function warningOf({
  known,
  report,
}: Mark): "Reported" | "Do not use" | undefined {
  if (report !== undefined) {
    return "Reported";
  }
  return known?.tags?.includes("do-not-use") ? "Do not use" : undefined;
}

/** The host of a website in the form that a browser gives it. */
function hostOf(website: string): string {
  const link = website.includes("://") ? website : `https://${website}`;
  return URL.canParse(link) ? new URL(link).hostname.replace(/\.+$/, "") : "";
}

/**
 * The report about a website, however its name is written. One about
 * example.com also covers pay.example.com, but never notexample.com.
 */
export function reportOfWebsite(
  { domains }: Labels,
  website: string,
): ReportedWebsite | undefined {
  let domain = hostOf(website);
  while (domain.includes(".")) {
    const report = domains?.get(domain);
    if (report !== undefined) {
      return { domain, ...report };
    }
    domain = domain.slice(domain.indexOf(".") + 1);
  }
  return undefined;
}

/** Whose an address is, when that is known. */
export function projectOf(
  { names, projects }: Labels,
  address: string,
): Project | undefined {
  return projects?.get(names.get(address)?.project ?? "");
}

/**
 * What to say about an address wherever it appears. Nothing on the page
 * about that address, which says it once at its top.
 */
export function useMark(address: string): Mark {
  const labels = useLabels();
  // the page of a token has its issuer behind the name
  const isSubject = Object.values(useParams()).some((param) =>
    param?.split("-").includes(address),
  );
  return isSubject ? {} : markOf(labels, address);
}

export interface NamedAddress extends KnownName {
  address: string;
}

const SHORTEST_NAME = 2;

/** Those with a text in their name, the ones that begin with it first. */
function namedLike<Named extends { name: string }>(
  all: Named[],
  text: string,
): Named[] {
  const wanted = text.trim().toLowerCase();
  if (wanted.length < SHORTEST_NAME) {
    return [];
  }
  const placeOf = ({ name }: Named) => name.toLowerCase().indexOf(wanted);
  return all
    .filter((named) => placeOf(named) !== -1)
    .toSorted(
      (a, b) =>
        Number(placeOf(a) > 0) - Number(placeOf(b) > 0) ||
        a.name.localeCompare(b.name),
    );
}

export function findNames({ names }: Labels, text: string): NamedAddress[] {
  const all = [...names].map(([address, known]) => ({ address, ...known }));
  return namedLike(all, text);
}

export function findProjects({ projects }: Labels, text: string): Project[] {
  return namedLike([...(projects?.values() ?? [])], text);
}
