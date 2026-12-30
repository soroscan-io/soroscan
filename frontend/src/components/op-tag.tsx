import {
  ArrowDownUp,
  ArrowRightLeft,
  Atom,
  CircleX,
  FileCodeCorner,
  FilePenLine,
  Settings2,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { UntrustedText } from "@/components/untrusted-text";
import { OP_TINT, type OpTone } from "@/lib/op-colors";
import { cn } from "@/lib/utils";

const ICONS: Record<OpTone, LucideIcon> = {
  failed: CircleX,
  dex: ArrowDownUp,
  config: Settings2,
  transfer: ArrowRightLeft,
  contract: FileCodeCorner,
  other: ArrowRightLeft,
  quantum: Atom,
  change: FilePenLine,
};

// a badge is a token of its own, not a mark inside a sentence, so it gets
// real room: a fixed 24px box with the content centred. It hangs from the top
// of its line, because an icon has no baseline to share with the text beside
// it and would push the words of the whole box up.
//
// The two sides carry different padding so the ink lands the same
// distance from both edges: an icon already holds 1.33px of its own
// whitespace at this size and a letter about 0.3px, so each side is the
// 7.3px target minus what its content brings.
const CHIP =
  "inline-flex h-6 items-center gap-1.5 rounded-sm ps-1.5 pe-[7px] align-top";

/** What kind of thing a row is about. */
export function OpTag({
  family,
  icon: Icon = ICONS[family],
  children,
}: {
  family: OpTone;
  /** stands in for the icon of the family */
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(CHIP, "max-w-80 shrink-0 font-medium", OP_TINT[family])}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="truncate">{children}</span>
    </span>
  );
}

/** The contract function a call invoked, rendered as its own code chip. */
export function FunctionChip({ name }: { name: string }) {
  return (
    <span
      className={cn(
        CHIP,
        "min-w-0 bg-muted px-1.5 font-mono text-foreground/80",
      )}
    >
      <span className="truncate">
        <UntrustedText value={name} maxLength={32} />
      </span>
    </span>
  );
}
