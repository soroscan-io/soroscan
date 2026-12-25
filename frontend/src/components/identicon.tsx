import { useMemo } from "react";
import { identiconFace, type IdenticonFace } from "@/lib/identicon";
import { cn } from "@/lib/utils";

function fallbackHue(value: string) {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

const CELL_PIXELS = 30;

function drawFace({ color, rows }: IdenticonFace): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = rows.length * CELL_PIXELS;
  const context = canvas.getContext("2d");
  if (context === null) {
    return null;
  }
  context.fillStyle = color;
  rows.forEach((row, y) =>
    row.forEach((filled, x) => {
      if (filled) {
        context.fillRect(
          x * CELL_PIXELS,
          y * CELL_PIXELS,
          CELL_PIXELS,
          CELL_PIXELS,
        );
      }
    }),
  );
  return canvas.toDataURL();
}

/**
 * SEP-33 identicon: the same account renders the same face here as in
 * Lobstr and StellarExpert. Contract and muxed addresses get a pixel
 * face derived from their payload bytes; garbage falls back to a
 * deterministic color chip.
 */
export function Identicon({
  address,
  // sits inline with body text, so it matches the text size rather than
  // the line box; a taller chip would outweigh the address beside it
  size = 14,
  className,
}: {
  address: string;
  size?: number;
  className?: string;
}) {
  const dataUrl = useMemo(() => {
    const face = identiconFace(address);
    return face && drawFace(face);
  }, [address]);

  if (!dataUrl) {
    return (
      <span
        className={cn("inline-block shrink-0", className)}
        style={{
          width: size,
          height: size,
          background: `hsl(${fallbackHue(address)} 55% 55%)`,
        }}
        aria-hidden="true"
      />
    );
  }

  return (
    <img
      src={dataUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      className={cn("shrink-0", className)}
      style={{ imageRendering: "pixelated" }}
    />
  );
}
