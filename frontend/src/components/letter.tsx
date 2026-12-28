import { cn } from "@/lib/utils";

function hueOf(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

/** The first letter of a name, always on the same color, for what has no logo. */
export function Letter({
  name,
  size,
  className,
}: {
  name: string;
  size: number;
  className?: string;
}) {
  return (
    <span
      // the glyph lives in a pseudo-element so the letter never leaks
      // into the copyable text of a sentence the chip sits in
      data-glyph={name.slice(0, 1)}
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center font-bold text-white before:content-[attr(data-glyph)]",
        className,
      )}
      style={{
        width: size,
        height: size,
        // a glyph drawn inside the chip, so it scales with the chip
        // rather than sitting on the text scale
        fontSize: Math.round(size * 0.5),
        lineHeight: 1,
        background: `hsl(${hueOf(name)} 55% 45%)`,
      }}
    />
  );
}
