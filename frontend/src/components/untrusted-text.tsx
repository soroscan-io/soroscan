import { sanitizeChainText } from "@/lib/format";
import { cn } from "@/lib/utils";

const ENDLESS = /\S{24}/; // longer than a word, and wider than some places

interface UntrustedTextProps {
  value: string;
  maxLength?: number;
  className?: string;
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
}: UntrustedTextProps) {
  const clean = sanitizeChainText(value);
  const truncated = clean.length > maxLength;
  const display = truncated ? clean.slice(0, maxLength) + "..." : clean;
  return (
    <bdi
      className={cn(ENDLESS.test(display) && "wrap-anywhere", className)}
      title={truncated ? clean : undefined}
    >
      {display}
    </bdi>
  );
}
