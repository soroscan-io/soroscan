import {
  Coins,
  FileCodeCorner,
  Hash,
  Layers,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { Place } from "@/lib/search";
import { cn } from "@/lib/utils";

const ICONS: Record<Place, LucideIcon> = {
  account: Wallet,
  contract: FileCodeCorner,
  tx: Hash,
  ledger: Layers,
  asset: Coins,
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
