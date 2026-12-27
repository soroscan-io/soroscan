import { Notice } from "@/components/notice";
import { isLate, type IndexStatus } from "@/lib/indexer/client";
import type { ContractInvocations } from "@/lib/queries";
import { cn } from "@/lib/utils";

/** Says that a list of calls does not reach the present, when that is so. */
export function LateNotice({ status }: { status?: IndexStatus }) {
  return isLate(status) ? (
    <Notice>
      This list is running late, so the newest calls are missing. They will show
      up once it has caught up.
    </Notice>
  ) : null;
}

export function NoCalls({ status }: { status?: IndexStatus }) {
  return (
    <p className="text-muted-foreground">
      {isLate(status)
        ? "So far no transaction is known that called this contract directly."
        : "No transaction has ever called this contract directly."}{" "}
      Other contracts may still use it.
    </p>
  );
}

/** Says how many calls have no row, because their details did not load. */
export function MissingCalls({
  data: { entries, indexed },
  className,
}: {
  data: ContractInvocations;
  className?: string;
}) {
  const missing = indexed.length - entries.length;
  return missing === 0 ? null : (
    <p className={cn("text-muted-foreground", className)}>
      {missing} of {indexed.length} transactions could not be loaded.
    </p>
  );
}
