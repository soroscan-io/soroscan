import { Address } from "@/components/address";
import { useStrategies } from "@/features/figures/use-strategies";
import { areOpposite } from "@/lib/figures";
import type { Figures, Vault } from "@/lib/indexer/figures";

/** The contract that a vault works for, and what that means for depositors. */
export function WorksWith({ vault }: { vault: Figures<Vault> }) {
  const { strategy } = vault;
  const { data = [] } = useStrategies([vault]);
  return strategy === undefined ? null : (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-muted-foreground">Works with</span>
        <Address value={strategy} />
      </p>
      {areOpposite(vault, data[0]) ? (
        <p className="text-pretty">
          Depositors gain when the traders of this market lose, and lose when
          the traders win.
        </p>
      ) : null}
    </div>
  );
}
