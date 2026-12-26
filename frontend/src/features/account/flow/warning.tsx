import { Address } from "@/components/address";
import { cn } from "@/lib/utils";

/** Points at the account that this one was made to be mistaken for. */
export function LookAlikeWarning({
  original,
  className,
}: {
  /** undefined for an account that looks like no other */
  original?: string;
  className?: string;
}) {
  if (original === undefined) {
    return null;
  }
  return (
    <div className={cn("text-destructive", className)}>
      <p>
        This address starts and ends like another one that moved more money
        here. Scammers make such addresses so that people copy the wrong one.
        The other one is
      </p>
      <Address value={original} full />
    </div>
  );
}
