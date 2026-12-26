import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { UntrustedText } from "@/components/untrusted-text";
import { truncateMiddle } from "@/lib/format";
import { kindOf, LABELS_REPO, labelsQuery, type Report } from "@/lib/labels";
import { ACTIVE_NETWORK, NETWORKS } from "@/lib/network";
import { cn } from "@/lib/utils";

function OutsideLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-link transition-colors hover:text-link-hover"
    >
      {children}
    </a>
  );
}

function issueForm(template: "name" | "report", address: string): string {
  const fields = new URLSearchParams({
    template: `${template}.yml`,
    title: `${template}: ${truncateMiddle(address, 6)}`,
    address,
  });
  return `${LABELS_REPO}/issues/new?${fields}`;
}

/** Warns about an address that others reported, and says why. */
export function ReportNotice({
  report,
  subject = "This address",
  className,
}: {
  report: Report;
  subject?: string;
  className?: string;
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
      {subject} was reported:{" "}
      <UntrustedText value={report.note} maxLength={200} />{" "}
      <a
        href={report.source}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-3"
      >
        Read the report
      </a>
    </p>
  );
}

const LINE = "flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground";

/**
 * How it is known who is behind an address, or where to say who it is. The
 * name itself stands in the title of the page.
 */
export function AddressLabel({ address }: { address: string }) {
  const { data: labels, isError } = useQuery(labelsQuery(ACTIVE_NETWORK));
  const known = labels?.names.get(address);
  const isReported = labels?.reports.has(address) ?? false;
  if (
    NETWORKS[ACTIVE_NETWORK].labelUrls.length === 0 ||
    (isReported && known === undefined) // the notice says all there is
  ) {
    return null;
  }
  return (
    <p className={LINE}>
      {known !== undefined ? (
        <>
          {/* the title is its name, which does not tell what it is */}
          <span>
            {kindOf(address, known)}{" "}
            {address.startsWith("C") ? "contract" : "account"}
          </span>
          <OutsideLink href={known.source}>Proof</OutsideLink>
        </>
      ) : labels !== undefined ? (
        <>
          <span>Name not known</span>
          <OutsideLink href={issueForm("name", address)}>
            Suggest one
          </OutsideLink>
        </>
      ) : isError ? (
        <span>
          Names and reports could not be loaded, so a warning may be missing.
        </span>
      ) : null}
      {isReported ? null : (
        <OutsideLink href={issueForm("report", address)}>Report</OutsideLink>
      )}
    </p>
  );
}
