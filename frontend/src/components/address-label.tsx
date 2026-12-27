import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { OutsideLink } from "@/components/outside-link";
import { ProjectLink } from "@/components/project-link";
import { UntrustedText } from "@/components/untrusted-text";
import { truncateMiddle } from "@/lib/format";
import {
  kindOf,
  labelsQuery,
  listForm,
  projectOf,
  warningOf,
  type Mark,
} from "@/lib/labels";
import { ACTIVE_NETWORK, NETWORKS } from "@/lib/network";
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

/** Stands before the address, because it is copied to send money there. */
export function MemoNotice() {
  return (
    <p className="flex gap-1.5">
      <span className="flex h-[1lh] items-center text-amber-800 dark:text-amber-400">
        <TriangleAlert className="size-3.5" aria-hidden="true" />
      </span>
      Payments to this address need a memo. Without it the money may not arrive.
    </p>
  );
}

const LINE = "flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground";

/** How it is known who is behind an address, or where to say who it is. */
export function AddressProof({ address }: { address: string }) {
  const { data: labels, isError } = useQuery(labelsQuery(ACTIVE_NETWORK));
  const known = labels?.names.get(address);
  const isReported = labels?.reports.has(address) ?? false;
  const form = { subject: truncateMiddle(address, 6), address };
  if (
    NETWORKS[ACTIVE_NETWORK].labelUrls.length === 0 ||
    (isReported && known === undefined) // the notice says all there is
  ) {
    return null;
  }
  return (
    <p className={LINE}>
      {known !== undefined ? (
        <OutsideLink href={known.source}>Proof</OutsideLink>
      ) : labels !== undefined ? (
        <>
          <span>Name not known</span>
          <OutsideLink href={listForm("name", form)}>Suggest one</OutsideLink>
        </>
      ) : isError ? (
        <span>
          Names and reports could not be loaded, so a warning may be missing.
        </span>
      ) : null}
      {isReported ? null : (
        <OutsideLink href={listForm("report", form)}>Report</OutsideLink>
      )}
    </p>
  );
}

/**
 * Whose an address is, what it is, and how that is known. The name itself
 * stands in the title of the page.
 */
export function AddressLabel({ address }: { address: string }) {
  const { data: labels } = useQuery(labelsQuery(ACTIVE_NETWORK));
  const known = labels?.names.get(address);
  const project = labels && projectOf(labels, address);
  // the warning above already says to stay away from it
  const isReplaced =
    known?.tags?.includes("old") && warningOf({ known }) === undefined;
  return (
    <div className={LINE}>
      {project === undefined ? null : <ProjectLink project={project} />}
      {known === undefined ? null : (
        <span>
          {kindOf(address, known)}{" "}
          {address.startsWith("C") ? "contract" : "account"}
        </span>
      )}
      <AddressProof address={address} />
      {isReplaced ? (
        <p className="w-full">The project has a newer one now.</p>
      ) : null}
    </div>
  );
}
