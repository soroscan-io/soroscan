import type { ReactNode } from "react";
import { Link } from "react-router";
import { InfoHint } from "@/components/info-hint";
import { formatAgo } from "@/lib/format";
import { appPath } from "@/lib/network";
import { useNow } from "@/lib/use-now";

/** How far a list reaches. The hint tells what is in it and what is not. */
export function Reach({
  what,
  ledger,
  closedAt,
  children,
}: {
  /** for example "All direct calls" */
  what: string;
  ledger?: number;
  closedAt?: string;
  children: ReactNode;
}) {
  const now = useNow();
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
      {ledger === undefined ? (
        what
      ) : (
        <span>
          {what} up to ledger{" "}
          <Link
            to={appPath(`/ledger/${ledger}`)}
            // on the baseline, another font can make the line higher
            className="align-top font-mono text-link transition-colors hover:text-link-hover"
          >
            {ledger.toLocaleString("en-US")}
          </Link>
          {closedAt === undefined ? null : ","}
        </span>
      )}{" "}
      {/* the hint never begins a line on its own */}
      <span className="flex items-center gap-x-1.5">
        {closedAt === undefined ? null : formatAgo(closedAt, now)}
        <InfoHint>{children}</InfoHint>
      </span>
    </p>
  );
}
