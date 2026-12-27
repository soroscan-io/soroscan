import { SegmentedBar, Swatch } from "@/components/segmented-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { ValueBar } from "@/features/entity-shell";
import type { Kinds } from "@/features/use-kinds";
import { OP_FILL } from "@/lib/op-colors";
import { cn } from "@/lib/utils";

/** How a list of transactions divides into kinds; picking one filters it. */
export function KindBar({ kinds, picked, pick }: Kinds) {
  return kinds.length === 0 ? null : (
    <div className="reveal-in flex flex-col gap-2">
      <SegmentedBar
        segments={kinds.map(({ name, tone, count }) => ({
          label: name,
          amount: BigInt(count),
          color: cn(
            OP_FILL[tone],
            "transition-opacity",
            picked !== undefined && picked !== name && "opacity-25",
          ),
        }))}
      />
      <div className="-mx-2 flex flex-wrap gap-y-1">
        {kinds.map(({ name, tone, count }) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === picked}
            onClick={() => pick(name)}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1 transition-colors hover:bg-muted",
              name === picked && "bg-muted",
              picked !== undefined && name !== picked && "opacity-60",
            )}
          >
            <Swatch color={OP_FILL[tone]} />
            <UntrustedText value={name} maxLength={32} />
            <span className="text-muted-foreground">
              {count.toLocaleString("en-US")}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Room for the bar and for one line of kinds, until they are known. */
export function KindBarSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-2 rounded-full" />
      <div className="py-1">
        <ValueBar className="h-4 w-48 max-w-full" />
      </div>
    </div>
  );
}
