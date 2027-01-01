import type { AmountLines } from "@/lib/amount-lines";
import { place, type Spot } from "@/lib/curve";
import { between } from "@/lib/motion";

/** What a drawing shows: from when to when, and up to which amount. */
interface View {
  span: [number, number];
  top: number;
}

/** A drawing of amounts at one moment of its way from one state to another. */
export interface Scene {
  lines: AmountLines;
  /** where its amounts are now, which can differ from those of the lines */
  spots: Spot[][];
  view: View;
}

export function sceneOf(lines: AmountLines): Scene {
  const { spots, span, top } = lines;
  return { lines, spots, view: { span, top } };
}

const lengthOf = ({ span: [start, end] }: View) => end - start || 1;

const hasSameDays = (one: AmountLines, other: AmountLines) =>
  one.spots.length === other.spots.length &&
  one.span.every((moment, index) => moment === other.span[index]);

/**
 * The way from one drawing to another. For the same days each amount moves to
 * its new height. Otherwise the longer one is looked at from closer or from
 * further away, so that a day only moves to where it belongs.
 */
export function wayBetween(from: Scene, to: Scene): (share: number) => Scene {
  if (from.spots[0].length !== to.spots[0].length) {
    return () => to;
  }
  const isSame = hasSameDays(from.lines, to.lines);
  const isCloser = lengthOf(from.view) > lengthOf(to.view);
  const { lines, spots } = isSame || !isCloser ? to : from;
  return (share) => {
    if (share === 1) {
      return to;
    }
    return {
      lines,
      spots: isSame
        ? spots.map((day, index) =>
            day.map(({ x, y }, line) => ({
              x,
              y: between(from.spots[index][line].y, y, share),
            })),
          )
        : spots,
      view: {
        span: [
          between(from.view.span[0], to.view.span[0], share),
          between(from.view.span[1], to.view.span[1], share),
        ],
        top: between(from.view.top, to.view.top, share),
      },
    };
  };
}

/** How the lines of a scene have to be moved to be seen that way, for an svg. */
export function zoomOf({ lines, view }: Scene): string {
  const wide = lengthOf(view);
  const across = lengthOf(lines) / wide;
  const along = ((lines.span[0] - view.span[0]) / wide) * 100;
  const up = lines.top / view.top;
  return `matrix(${across} 0 0 ${up} ${along} ${100 * (1 - up)})`;
}

const LONE = 0.004; // half the width of a day that stands alone

/** The places of an amount, apart for every run of days without a gap. */
function runsOf({ spots, lines: { runs } }: Scene, line: number): Spot[][] {
  return runs.map(([from, to]) => {
    const run = spots.slice(from, to + 1).map((day) => day[line]);
    return from === to
      ? [-LONE, LONE].map((aside) => ({
          x: Math.min(1, Math.max(0, run[0].x + aside)),
          y: run[0].y,
        }))
      : run;
  });
}

const pathOf = (run: Spot[]) => `M${run.map(place).join("L")}`;

export function linePath(scene: Scene, line: number): string {
  return runsOf(scene, line).map(pathOf).join("");
}

/** The surface between nothing and one of the amounts. */
export function surfacePath(scene: Scene, line: number): string {
  return runsOf(scene, line)
    .map((run) => {
      const [first, last] = [run[0], run[run.length - 1]];
      return `${pathOf(run)}L${place({ x: last.x, y: 1 })}L${place({ x: first.x, y: 1 })}Z`;
    })
    .join("");
}
