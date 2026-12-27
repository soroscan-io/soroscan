import { BookOpen, Globe, LayoutGrid } from "lucide-react";
import { GithubIcon } from "@/components/icons";
import { OutsideLink } from "@/components/outside-link";
import { Panel } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import { Row, ValueBar } from "@/features/entity-shell";
import { linksOf } from "@/features/project/links";
import { listForm, type Project } from "@/lib/labels";
import { kindWord } from "@/lib/projects";

/** What kind of project it is, and where it speaks for itself. */
export function AboutProject({ project }: { project: Project }) {
  const { name, kind } = project;
  return (
    <Panel
      title={
        <>
          About <UntrustedText value={name} maxLength={60} />
        </>
      }
    >
      <dl>
        <Row icon={LayoutGrid} label="Kind">
          <UntrustedText value={kindWord(kind)} maxLength={30} />
        </Row>
        {linksOf(project).map(({ icon, label, href, place }) => (
          <Row key={label} icon={icon} label={label}>
            <OutsideLink href={href}>
              <UntrustedText value={place} />
            </OutsideLink>
          </Row>
        ))}
      </dl>
      <p className="pt-3 text-muted-foreground">
        Something is wrong?{" "}
        <OutsideLink href={listForm("correction", { subject: name })}>
          Tell us
        </OutsideLink>
      </p>
    </Panel>
  );
}

const ROWS = [
  { icon: LayoutGrid, label: "Kind" },
  { icon: Globe, label: "Website" },
  { icon: BookOpen, label: "Docs" },
  { icon: GithubIcon, label: "Source code" },
];

export function AboutProjectSkeleton() {
  return (
    <Panel title={<ValueBar className="w-36" />}>
      <dl>
        {ROWS.map(({ icon, label }) => (
          <Row key={label} icon={icon} label={label}>
            <ValueBar className="h-4 w-40 max-w-full" />
          </Row>
        ))}
      </dl>
    </Panel>
  );
}
