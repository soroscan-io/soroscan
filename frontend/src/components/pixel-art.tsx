import type { CSSProperties, ReactNode } from "react";
import type { Art } from "@/lib/pixel-drawings";
import { cn } from "@/lib/utils";

const PIXEL_DELAY_MS = 25;

/** Draws the squares in the text color. */
export function PixelArt({
  rows,
  className,
  style,
}: {
  rows: boolean[][];
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox={`0 0 ${rows.length} ${rows.length}`}
      shapeRendering="crispEdges"
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0", className)}
      style={style}
    >
      {rows.flatMap((row, y) =>
        row.map((isFilled, x) =>
          isFilled ? (
            <rect
              key={`${x}-${y}`}
              x={x}
              y={y}
              width="1"
              height="1"
              style={{
                // left to right, with a ragged edge
                animationDelay: `${(x + (y % 3)) * PIXEL_DELAY_MS}ms`,
              }}
            />
          ) : null,
        ),
      )}
    </svg>
  );
}

const TILE =
  "grid size-14 shrink-0 place-items-center overflow-hidden rounded-xl sm:size-20 sm:rounded-2xl";

/** The square at the top of a page that shows what the page is about. */
export function Tile({
  hasWarning = false,
  children,
}: {
  hasWarning?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        TILE,
        hasWarning && "outline-2 outline-offset-2 outline-destructive",
      )}
    >
      {children}
    </span>
  );
}

/** A tile in a tint of the picture's own color. */
export function PixelTile({
  art,
  hasWarning,
}: {
  art: Art;
  hasWarning?: boolean;
}) {
  return (
    <Tile hasWarning={hasWarning}>
      <span
        className={cn(
          "grid size-full place-items-center bg-current/15",
          art.className,
        )}
        style={{ color: art.color }}
      >
        {/* a multiple of seven, so that every square is equally large */}
        <PixelArt
          rows={art.rows}
          className="pixels-in size-[35px] sm:size-[56px]"
        />
      </span>
    </Tile>
  );
}
