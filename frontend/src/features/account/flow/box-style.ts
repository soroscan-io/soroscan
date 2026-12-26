import type { CSSProperties } from "react";
import { CARD_WIDTH, type Box } from "@/lib/flow/layout";

// the map is laid out in pixels at the default text size and drawn in rem,
// so it grows together with its text
export const rem = (pixels: number) => `${pixels / 16}rem`;

export function boxStyle({ x, y, height }: Box): CSSProperties {
  return {
    position: "absolute",
    left: rem(x),
    top: rem(y),
    width: rem(CARD_WIDTH),
    height: rem(height),
  };
}
