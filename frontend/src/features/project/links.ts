import { BookOpen, CodeXml, Globe } from "lucide-react";
import { GithubIcon, type Icon } from "@/components/icons";
import type { Project } from "@/lib/labels";
import { placeOf } from "@/lib/projects";

interface ProjectLink {
  icon: Icon;
  label: string;
  href: string;
  /** where it leads */
  place: string;
}

const GITHUB = "https://github.com/";

/** Where a project speaks for itself, as far as the list knows. */
export function linksOf({ website, docs, sourceCode }: Project): ProjectLink[] {
  const links = [
    { icon: Globe, label: "Website", href: website },
    { icon: BookOpen, label: "Docs", href: docs, hasPath: true },
    {
      icon: sourceCode?.startsWith(GITHUB) ? GithubIcon : CodeXml,
      label: "Source code",
      href: sourceCode,
      hasPath: true,
    },
  ];
  return links.flatMap(({ href, hasPath, ...link }) =>
    href === undefined
      ? []
      : [{ ...link, href, place: placeOf(href, hasPath) }],
  );
}
