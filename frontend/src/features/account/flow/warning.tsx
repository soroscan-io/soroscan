import { Address } from "@/components/address";
import type { Flow } from "@/features/account/flow/use-flow";
import { isReported } from "@/lib/flow/text";
import { cn } from "@/lib/utils";

/** Says why an account deserves a second look, when it does. */
export function Warning({
  flow,
  address,
  className,
}: {
  flow: Flow;
  address: string;
  className?: string;
}) {
  const original = flow.lookAlikes.get(address);
  if (isReported(flow.names[address])) {
    return (
      <p className={cn("text-destructive", className)}>
        The StellarExpert directory lists this account as malicious or unsafe.
      </p>
    );
  }
  if (original !== undefined) {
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
  return null;
}
