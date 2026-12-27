import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { OutsideLink } from "@/components/outside-link";
import { ProjectLink } from "@/components/project-link";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { truncateMiddle } from "@/lib/format";
import {
  hasLabels,
  labelsQuery,
  listForm,
  projectOf,
  warningOf,
  type Mark,
} from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { cn } from "@/lib/utils";

/** Warns about an address or a website, and links to what shows it. */
export function Warning({
  evidence,
  className,
  children,
}: {
  evidence: { href: string; words: string };
  className?: string;
  children: ReactNode;
}) {
  return (
    <p
      className={cn(
        // solid, because the picture of the page may lie behind it
        "rounded-xl bg-[color-mix(in_oklab,var(--destructive)_10%,var(--background))] px-4 py-3",
        className,
      )}
    >
      <TriangleAlert
        className="me-2 inline size-4 -translate-y-px text-destructive"
        aria-hidden="true"
      />
      {children}{" "}
      <a
        href={evidence.href}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-3"
      >
        {evidence.words}
      </a>
    </p>
  );
}

/** Why to stay away from an address: others reported it, or its own project did. */
export function WarningNotice({
  mark,
  subject = "address",
  className,
}: {
  mark: Mark;
  /** what the reader is looking at; of a token this is about its issuer */
  subject?: "address" | "contract" | "account" | "token";
  className?: string;
}) {
  const { known, report } = mark;
  if (report !== undefined) {
    return (
      <Warning
        evidence={{ href: report.source, words: "Read the report" }}
        className={className}
      >
        {subject === "token" ? "The issuer of this token" : "This address"} was
        reported: <UntrustedText value={report.note} maxLength={200} />
      </Warning>
    );
  }
  return known === undefined || warningOf(mark) === undefined ? null : (
    <Warning
      evidence={{ href: known.source, words: "See the proof" }}
      className={className}
    >
      Do not use this {subject}. Its own project warns about it.
    </Warning>
  );
}

/** Says what a payment needs, which is not known from the address alone. */
export function MemoNotice() {
  return (
    <p className="rounded-xl bg-[color-mix(in_oklab,var(--color-amber-500)_10%,var(--background))] px-4 py-3">
      <TriangleAlert
        className="me-2 inline size-4 -translate-y-px text-amber-800 dark:text-amber-400"
        aria-hidden="true"
      />
      Payments to this address need a memo. Without it the money may not arrive.
    </p>
  );
}

/**
 * Whose an address is, what proves that, and where to report it. Each of them
 * stands on its own in a line of facts.
 */
export function Owner({
  address,
  isTitle = false,
  children,
}: {
  address: string;
  /** whether its name is the title of the page */
  isTitle?: boolean;
  /** what to say where nobody knows it, and nobody reported it */
  children?: ReactNode;
}) {
  const { data: labels, isPending } = useQuery(labelsQuery(ACTIVE_NETWORK));
  if (!hasLabels(ACTIVE_NETWORK)) {
    return null;
  }
  if (isPending) {
    return (
      <span className="flex h-[1lh] items-center">
        <Skeleton className="h-4 w-44" />
      </span>
    );
  }
  const known = labels?.names.get(address);
  const project = labels && projectOf(labels, address);
  const isReported = labels?.reports.has(address) ?? false;
  return (
    <>
      {project !== undefined ? (
        <ProjectLink project={project} />
      ) : known === undefined || isTitle ? null : (
        <UntrustedText value={known.name} maxLength={60} />
      )}
      {known !== undefined ? (
        <OutsideLink href={known.source}>Proof</OutsideLink>
      ) : labels === undefined ? (
        <span>
          Names and reports could not be loaded, so a warning may be missing.
        </span>
      ) : isReported ? null : (
        children
      )}
      {isReported ? null : (
        <OutsideLink
          href={listForm("report", {
            subject: truncateMiddle(address, 6),
            address,
          })}
        >
          Report
        </OutsideLink>
      )}
    </>
  );
}
