import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Rows tied together by lines. A level takes less room in a narrow panel. */
export function Tree({
  label,
  className,
  children,
}: {
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <ol
      aria-label={label}
      className={cn("[--tree-step:24px] stacked:[--tree-step:16px]", className)}
    >
      {children}
    </ol>
  );
}

const LEAST_ROOM = "12rem"; // for the words, at any depth

export function TreeRow({
  depth = 1,
  className,
  children,
}: {
  depth?: number;
  className?: string;
  children: ReactNode;
}) {
  const indent = `var(--tree-step) * ${depth}`;
  return (
    <li
      className={cn("relative py-2", className)}
      style={{
        paddingInlineStart: `calc(${indent})`,
        minWidth: `calc(${indent} + ${LEAST_ROOM})`,
      }}
    >
      {children}
    </li>
  );
}

// where the line of a level stands: in the middle of the identicon of the
// address it drops out of. It is one pixel wide, so its box starts half a
// pixel before that
function lineOf(level: number): string {
  return `calc(var(--tree-step) * ${level} + 6.5px)`;
}

// how far the elbow reaches toward the label
const STUB = "min(10px, var(--tree-step) - 11px)";

// the elbow points at the row's first line rather than at the middle of the
// row, so a label that wraps to two lines does not drag the connector down
// into the gap between them. It assumes the row's own py-2
const FIRST_LINE = "calc(0.5rem + 0.5lh)";

/**
 * The line an ancestor draws through a row, saying its branch continues
 * below. Positioned against the row box rather than its contents, so it
 * runs the full height and meets the row below without a break.
 */
export function TreeGuide({ level }: { level: number }) {
  return (
    <span
      className="absolute inset-y-0 w-px bg-border"
      style={{ insetInlineStart: lineOf(level) }}
    />
  );
}

/**
 * The corner that ties a row to its parent: down from the row above, then
 * across to the label. The last child stops at its own first line instead
 * of carrying the line on to a sibling that is not there.
 */
export function TreeElbow({
  level = 0,
  last,
}: {
  /** the level of the parent */
  level?: number;
  last: boolean;
}) {
  return (
    <>
      <span
        className={cn("absolute top-0 w-px bg-border", !last && "bottom-0")}
        style={{
          insetInlineStart: lineOf(level),
          height: last ? FIRST_LINE : undefined,
        }}
      />
      <span
        className="absolute h-px bg-border"
        style={{
          insetInlineStart: lineOf(level),
          top: FIRST_LINE,
          width: STUB,
        }}
      />
    </>
  );
}
