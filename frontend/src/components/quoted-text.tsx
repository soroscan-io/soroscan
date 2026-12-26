import type { ComponentProps } from "react";
import { Address } from "@/components/address";
import { sanitizeChainText } from "@/lib/format";
import { readId } from "@/lib/search";

const ADDRESS = /\b([GC][A-Z2-7]{55})\b/;

/**
 * A string the way the chain has it, in quotes. An address in it looks and
 * works like every other address, a warning about it included.
 */
export function QuotedText({
  value,
  full,
}: { value: string } & Pick<ComponentProps<typeof Address>, "full">) {
  const parts = sanitizeChainText(value)
    .split(ADDRESS)
    .filter((part) => part !== "");
  if (parts.length === 0) {
    return '""';
  }
  return parts.map((part, index) => {
    const opening = index === 0 ? '"' : "";
    const closing = index === parts.length - 1 ? '"' : "";
    if (!ADDRESS.test(part) || readId(part) === undefined) {
      return opening + part + closing;
    }
    return (
      // no line starts with a quote that closes, or ends with one that opens
      <span key={index} className="whitespace-nowrap">
        {opening}
        <Address
          value={part}
          full={full}
          // deep in a tree a name can take all the room there is beside
          // the quotes
          className={
            full === "wide" ? "max-w-[calc(100%-2ch)] flex-wrap" : undefined
          }
        />
        {closing}
      </span>
    );
  });
}
