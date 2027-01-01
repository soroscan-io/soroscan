import { When } from "@/components/when";
import { isOld, readHourly } from "@/lib/figures";
import type { Figures } from "@/lib/indexer/figures";
import type { Value } from "@/lib/indexer/value";
import { useNow } from "@/lib/use-now";
import { worthsIn } from "@/lib/value";

/** Says so where some of what is shown should have been read again by now. */
export function OldFigures({
  figures,
  newest,
}: {
  figures: Figures[];
  /** what they are worth, missing where that could not be loaded */
  newest?: Value;
}) {
  const now = useNow();
  const oldest = readHourly(figures, newest && worthsIn(newest))
    .toSorted((a, b) => (a.takenAt < b.takenAt ? -1 : 1))
    .at(0);
  return oldest !== undefined && isOld(oldest, now) ? (
    <p className="text-muted-foreground">
      Last read <When at={oldest.takenAt} />, so it can be different by now.
    </p>
  ) : null;
}
