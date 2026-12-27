import type { ReactNode } from "react";
import { sanitizeChainText, type Span } from "@/lib/format";
import { cn } from "@/lib/utils";

const ENDLESS = /\S{24}/; // longer than a word, and wider than some places

interface UntrustedTextProps {
  value: string;
  maxLength?: number;
  className?: string;
  /** the parts of what is shown that stand out, in order and apart */
  marksIn?: (shown: string) => Span[];
}

function withMarks(text: string, spans: Span[]): ReactNode {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of spans) {
    parts.push(
      text.slice(at, start),
      <mark key={start} className="rounded-xs bg-foreground/10 text-foreground">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  return [...parts, text.slice(at)];
}

/**
 * The only allowed way to render a chain-derived string (memos, asset
 * codes, contract metadata, toml fields). Sanitizes hostile characters,
 * isolates bidi context, caps length, and keeps a word without an end from
 * widening the page.
 */
export function UntrustedText({
  value,
  maxLength = 120,
  className,
  marksIn,
}: UntrustedTextProps) {
  const clean = sanitizeChainText(value);
  const truncated = clean.length > maxLength;
  const display = truncated ? clean.slice(0, maxLength) + "..." : clean;
  return (
    <bdi
      className={cn(ENDLESS.test(display) && "wrap-anywhere", className)}
      title={truncated ? clean : undefined}
    >
      {marksIn === undefined ? display : withMarks(display, marksIn(display))}
    </bdi>
  );
}
