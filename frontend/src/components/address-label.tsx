import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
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
  className,
}: {
  report: Report;
  className?: string;
}) {
  return (
    <p className={cn("text-destructive", className)}>
      This address was reported:{" "}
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

/** Who is behind an address when that is known, and where to say so. */
export function AddressLabel({ address }: { address: string }) {
  const { data: labels } = useQuery(labelsQuery(ACTIVE_NETWORK));
  if (NETWORKS[ACTIVE_NETWORK].labelUrls.length === 0) {
    return null;
  }
  const known = labels?.names.get(address);
  const report = labels?.reports.get(address);
  return (
    <div className="flex flex-col gap-3 text-muted-foreground">
      <p className="flex flex-wrap gap-x-4 gap-y-1">
        {known !== undefined ? (
          <>
            <span>
              <UntrustedText
                value={known.name}
                maxLength={60}
                className="font-medium text-foreground"
              />{" "}
              {kindOf(address, known)}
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
        ) : null}
        {report === undefined ? (
          <OutsideLink href={issueForm("report", address)}>Report</OutsideLink>
        ) : null}
      </p>
      {report === undefined ? null : (
        <ReportNotice
          report={report}
          className="rounded-lg bg-destructive/10 px-4 py-3 text-foreground"
        />
      )}
    </div>
  );
}
