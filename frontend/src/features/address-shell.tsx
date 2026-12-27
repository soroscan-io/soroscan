import type { ReactNode } from "react";
import { Link } from "react-router";
import { Address } from "@/components/address";
import {
  AddressProof,
  MemoNotice,
  WarningNotice,
} from "@/components/address-label";
import { ProjectLink } from "@/components/project-link";
import { ProjectPicture } from "@/components/project-picture";
import { UntrustedText } from "@/components/untrusted-text";
import { EntityShell, type EntityTab } from "@/features/entity-shell";
import { identiconFace } from "@/lib/identicon";
import {
  kindOf,
  markOf,
  projectOf,
  useLabels,
  warningOf,
  type KnownName,
  type Project,
} from "@/lib/labels";
import { projectPath } from "@/lib/projects";

const LOGO_SIZE = 28;

/** The name of a project itself, which leads there. */
function ProjectTitle({ project }: { project: Project }) {
  return (
    <Link
      to={projectPath(project)}
      className="inline-flex items-baseline gap-2.5 transition-colors hover:text-link"
    >
      <ProjectPicture
        project={project}
        size={LOGO_SIZE}
        className="self-center"
      />
      <UntrustedText value={project.name} maxLength={60} />
    </Link>
  );
}

/**
 * The frame of a page about one address: whose it is, what it is, and how
 * that is known.
 */
export function AddressShell({
  address,
  shown = address,
  sort,
  notice,
  tabs,
  children,
}: {
  address: string;
  /** as it was given, which may name a part of the account */
  shown?: string;
  sort: "account" | "contract";
  /** what else to warn about */
  notice?: ReactNode;
  tabs?: EntityTab[];
  children?: ReactNode;
}) {
  const labels = useLabels();
  const mark = markOf(labels, address);
  const { known } = mark;
  const isUnsafe = warningOf(mark) !== undefined;
  const project = labels && projectOf(labels, address);
  // its name is said once, and then the title leads there
  const isProject = project !== undefined && project.name === known?.name;
  const sentence = ({ tags }: KnownName) =>
    `${kindOf(address, known)} ${sort}${tags?.includes("old") && !isUnsafe ? ", replaced by a newer one" : ""}`;
  return (
    <EntityShell
      title={
        isProject ? (
          <ProjectTitle project={project} />
        ) : known === undefined ? (
          `${sort.charAt(0).toUpperCase()}${sort.slice(1)}`
        ) : (
          <UntrustedText value={known.name} maxLength={60} />
        )
      }
      kind={known && sentence(known)}
      art={identiconFace(address) ?? undefined}
      hasWarning={isUnsafe}
      identifier={
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
          <Address value={shown} full byKind />
          {project === undefined || isProject ? null : (
            <ProjectLink project={project} />
          )}
          <AddressProof address={address} />
        </div>
      }
      notice={
        <>
          <WarningNotice mark={mark} subject={sort} />
          {known?.tags?.includes("memo-required") ? <MemoNotice /> : null}
          {notice}
        </>
      }
      tabs={tabs}
    >
      {children}
    </EntityShell>
  );
}
