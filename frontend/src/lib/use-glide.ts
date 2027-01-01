import { useLayoutEffect, useRef } from "react";
import { ANSWER_MS, EASE, isStill } from "@/lib/motion";

const NAME = "glide";

/** Lets the rows of a table move to their new places when their order changes. */
export function useGlide() {
  const body = useRef<HTMLTableSectionElement>(null);
  const before = useRef<Map<Element, number>>(undefined);

  /** Call it right before the order changes; rows on their way count as seen. */
  function remember() {
    before.current = new Map(
      [...(body.current?.children ?? [])].map((row) => [
        row,
        row.getBoundingClientRect().top,
      ]),
    );
  }

  useLayoutEffect(() => {
    const places = before.current;
    before.current = undefined;
    if (places === undefined || isStill()) {
      return;
    }
    const rows = [...(body.current?.children ?? [])];
    for (const move of rows.flatMap((row) => row.getAnimations())) {
      if (move.id === NAME) {
        move.cancel();
      }
    }
    // all places are read before anything moves, or each would be laid out anew
    const moves = rows.map((row) => {
      const from = places.get(row);
      return from === undefined ? 0 : from - row.getBoundingClientRect().top;
    });
    for (const [index, move] of moves.entries()) {
      if (move !== 0) {
        rows[index].animate(
          [{ transform: `translateY(${move}px)` }, { transform: "none" }],
          { id: NAME, duration: ANSWER_MS, easing: EASE },
        );
      }
    }
  });

  return { body, remember };
}
