import { Blocks, FileCodeCorner, Hash, Layers, Wallet } from "lucide-react";
import { TokenIcon, type Icon } from "@/components/icons";
import type { Destination } from "@/lib/search";
import { cn } from "@/lib/utils";

const ICONS: Record<Destination["type"], Icon> = {
  project: Blocks,
  account: Wallet,
  contract: FileCodeCorner,
  tx: Hash,
  ledger: Layers,
  asset: TokenIcon,
};

/** Whether it is an account, a contract, or something else, at a glance. */
export function PlaceIcon({
  place,
  className,
}: {
  place: Destination["type"];
  className?: string;
}) {
  const Icon = ICONS[place];
  return (
    <Icon
      className={cn("shrink-0 text-muted-foreground", className)}
      aria-hidden="true"
    />
  );
}
