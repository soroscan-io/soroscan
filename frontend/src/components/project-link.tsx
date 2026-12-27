import { Link } from "react-router";
import { ProjectPicture } from "@/components/project-picture";
import { UntrustedText } from "@/components/untrusted-text";
import type { Project } from "@/lib/labels";
import { projectPath } from "@/lib/projects";

/** A project within a line of text, with its picture before its name. */
export function ProjectLink({ project }: { project: Project }) {
  return (
    <Link
      to={projectPath(project)}
      className="inline-flex items-baseline gap-1.5 text-link transition-colors hover:text-link-hover"
    >
      <ProjectPicture project={project} size={16} className="self-center" />
      <UntrustedText value={project.name} maxLength={60} />
    </Link>
  );
}
