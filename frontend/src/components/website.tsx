import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { Warning } from "@/components/address-label";
import { OutsideLink } from "@/components/outside-link";
import { UntrustedText } from "@/components/untrusted-text";
import type { Span } from "@/lib/format";
import { reportOfWebsite, useLabels, type ReportedWebsite } from "@/lib/labels";

/** A text behind the warning, because it names a website that was reported. */
export function WithWarning({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-baseline gap-1.5">
      <TriangleAlert
        className="size-3.5 shrink-0 self-center text-destructive"
        aria-hidden="true"
      />
      <span className="sr-only">Reported website: </span>
      {children}
    </span>
  );
}

/** The name of a website, which carries the warning when it was reported. */
export function Website({
  name,
  maxLength,
  isLink = false,
  className,
  marksIn,
}: {
  name: string;
  maxLength: number;
  /** leads there, unless it was reported */
  isLink?: boolean;
  className?: string;
  /** the parts of it that stand out */
  marksIn?: (shown: string) => Span[];
}) {
  const isReported = reportOfWebsite(useLabels(), name) !== undefined;
  const text = (
    <UntrustedText
      value={name}
      maxLength={maxLength}
      className={className}
      marksIn={marksIn}
    />
  );
  if (isReported) {
    return <WithWarning>{text}</WithWarning>;
  }
  return isLink ? (
    <OutsideLink href={`https://${name}`}>{text}</OutsideLink>
  ) : (
    text
  );
}

/** Warns about a website that others reported, and says why. */
export function WebsiteNotice({
  website,
  whose,
  className,
}: {
  website: ReportedWebsite;
  /** what it has to do with the page, such as "of this token" */
  whose?: string;
  className?: string;
}) {
  const name = <UntrustedText value={website.domain} />;
  return (
    <Warning
      evidence={{ href: website.source, words: "Read the report" }}
      className={className}
    >
      {whose === undefined ? (
        <>The website {name}</>
      ) : (
        <>
          The website {whose}, {name},
        </>
      )}{" "}
      was reported: <UntrustedText value={website.note} maxLength={200} />
    </Warning>
  );
}
