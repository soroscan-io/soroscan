import { FileCodeCorner, Hash, Layers, Wallet } from "lucide-react";
import { TokenIcon, type Icon } from "@/components/icons";
import type { Place } from "@/lib/search";
import { cn } from "@/lib/utils";

const ICONS: Record<Place, Icon> = {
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
  place: Place;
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
