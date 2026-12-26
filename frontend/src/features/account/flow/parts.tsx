import type { ComponentProps } from "react";
import { Identicon } from "@/components/identicon";
import { UntrustedText } from "@/components/untrusted-text";
import { useFlowScene } from "@/features/account/flow/context";
import { codeOf, formatGlance } from "@/lib/flow/text";
import { truncateMiddle } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The shape all cards share; one fills the box it is placed in. */
export function FlowCard({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative flex h-full flex-col justify-center rounded-lg px-3",
        className,
      )}
      {...props}
    />
  );
}

export function Who({ address }: { address: string }) {
  const { flow } = useFlowScene();
  const known = flow.labels.names.get(address);
  const isDoubled =
    flow.lookAlikes.has(address) ||
    [...flow.lookAlikes.values()].includes(address);
  return (
    <span data-address={address} className="flex min-w-0 items-center gap-1.5">
      <Identicon address={address} />
      {known === undefined ? (
        <UntrustedText
          value={truncateMiddle(address, isDoubled ? 8 : 4)}
          className="font-mono"
        />
      ) : (
        <UntrustedText
          value={known.name}
          maxLength={60}
          className="truncate font-medium"
        />
      )}
    </span>
  );
}

export function Amount({ stroops, asset }: { stroops: bigint; asset: string }) {
  return (
    <span className="tabular-nums">
      {formatGlance(stroops)}{" "}
      <UntrustedText value={codeOf(asset)} maxLength={12} />
    </span>
  );
}
