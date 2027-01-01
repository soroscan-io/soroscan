import { Identicon } from "@/components/identicon";
import { UntrustedText } from "@/components/untrusted-text";
import { From, HoldingRow, PICTURE_SIZE } from "@/features/holding";
import { ShareBar } from "@/features/figures/share-bar";
import { amountText, type Tokens } from "@/features/figures/use-tokens";
import { shareText } from "@/lib/figures";
import { count } from "@/lib/flow/text";
import type { Vault, VaultPart } from "@/lib/indexer/figures";

function PartRow({
  part: { contract, name, amount, isPaused, lentTo },
  isCounted,
  whole,
  text,
}: {
  part: VaultPart;
  isCounted: boolean;
  whole: bigint;
  text?: string;
}) {
  return (
    <HoldingRow
      picture={
        <Identicon
          address={contract}
          size={PICTURE_SIZE}
          className="rounded-sm"
        />
      }
      name={
        <span className="font-medium">
          {name === undefined ? (
            "Without a name"
          ) : (
            <UntrustedText value={name} maxLength={60} />
          )}
        </span>
      }
      amount={text ?? "-"}
      origin={
        lentTo === undefined ? (
          <From what="in" address={contract} />
        ) : (
          <From what="lent to" address={lentTo} />
        )
      }
      worth={`${shareText(amount, whole)} of it${isPaused ? ", paused" : ""}${isCounted ? "" : ", not counted"}`}
    >
      <div className="pt-2">
        <ShareBar part={amount} whole={whole} color="bg-chart" />
      </div>
    </HoldingRow>
  );
}

/** Where a vault put what it keeps, the largest part first. */
export function Placement({
  vault,
  counts,
  tokens,
}: {
  vault: Vault;
  /** what counts of it: not always what lies in a place nobody can check */
  counts: "all" | "known" | "none";
  tokens: Tokens;
}) {
  const { asset, parts, idle = 0n, total } = vault;
  if (parts.length === 0) {
    return null;
  }
  const used = parts
    .filter(({ amount }) => amount > 0n)
    .toSorted((a, b) => (a.amount < b.amount ? 1 : -1));
  const unused = parts.length - used.length;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="font-medium">Where it is placed</h3>
      <ul className="divide-y divide-border/60">
        {used.map((part) => (
          <PartRow
            key={part.contract}
            part={part}
            isCounted={counts === "all" || (counts === "known" && part.isKnown)}
            whole={total}
            text={amountText(part.amount, asset, tokens)}
          />
        ))}
      </ul>
      {idle === 0n ? null : (
        <p className="flex flex-wrap justify-between gap-x-4 border-t border-border/60 pt-3 first:border-t-0">
          <span>Kept in the vault itself</span>
          <span className="font-mono">
            {amountText(idle, asset, tokens) ?? "-"}
          </span>
        </p>
      )}
      {unused === 0 ? null : (
        <p className="pt-2 text-muted-foreground">
          {count(unused, used.length === 0 ? "place" : "other place")} it can
          use {unused === 1 ? "has" : "have"} nothing of it now.
        </p>
      )}
    </div>
  );
}
