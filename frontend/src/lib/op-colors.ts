import type { OpFamily } from "@/lib/activity";

/** A change is what to know first: a contract that got other code. */
export type OpTone = OpFamily | "failed" | "quantum" | "change";

/** The color of each kind of transaction, for a shape filled with it. */
export const OP_FILL: Record<OpTone, string> = {
  transfer: "bg-emerald-600",
  contract: "bg-sky-600 dark:bg-sky-500",
  dex: "bg-violet-600 dark:bg-violet-500",
  config: "bg-muted-foreground/60",
  other: "bg-muted-foreground/60",
  failed: "bg-destructive",
  quantum: "bg-fuchsia-600 dark:bg-fuchsia-500",
  change: "bg-amber-500",
};

/** The same colors for words on a tint of them. */
export const OP_TINT: Record<OpTone, string> = {
  transfer: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-400",
  contract: "bg-sky-500/10 text-sky-800 dark:text-sky-400",
  dex: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
  config: "bg-muted text-muted-foreground",
  other: "bg-muted text-muted-foreground",
  failed: "bg-destructive/10 text-destructive",
  quantum: "bg-fuchsia-500/10 text-fuchsia-800 dark:text-fuchsia-400",
  change: "bg-amber-500/10 text-amber-800 dark:text-amber-400",
};
