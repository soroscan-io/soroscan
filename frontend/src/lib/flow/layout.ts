import type { Side } from "@/lib/flow/parties";

// every length is in pixels at the default text size
export const CARD_WIDTH = 244;
const COLUMN_GAP = 80; // four columns fill the page's full width
const CARD_GAP = 10;
const GROUP_GAP = 28;

/** The cards that hang on one card, in the next column. */
export interface Group {
  /** the card it belongs to; undefined for the account in the middle */
  parent?: string;
  side: Side;
  /** columns away from the middle, from 1 */
  depth: number;
  cards: Array<{ id: string; height: number }>;
}

export interface Box {
  x: number;
  y: number;
  height: number;
}

export interface MapLayout {
  width: number;
  height: number;
  start: Box;
  cards: Map<string, Box>;
  /** left edge of every column, by its signed distance to the middle */
  columns: Map<number, number>;
}

/**
 * Places one column per hop, money coming in on the left and going out on the
 * right. A group starts level with its card and moves down only as far as the
 * group above it needs, so the largest amounts read as one straight row and
 * opening a card never moves what is already there.
 */
export function layoutMap(startHeight: number, groups: Group[]): MapLayout {
  const reach = (side: Side) =>
    Math.max(
      0,
      ...groups.filter((group) => group.side === side).map((g) => g.depth),
    );
  const [before, after] = [reach("in"), reach("out")];
  const xOf = (column: number) => (column + before) * (CARD_WIDTH + COLUMN_GAP);

  const start = { x: xOf(0), y: 0, height: startHeight };
  const cards = new Map<string, Box>();
  const levelOf = ({ parent }: Group) =>
    parent === undefined ? 0 : (cards.get(parent)?.y ?? 0);

  for (let depth = 1; depth <= Math.max(before, after); depth++) {
    for (const side of ["in", "out"] as const) {
      const column = groups
        .filter((group) => group.depth === depth && group.side === side)
        .sort((a, b) => levelOf(a) - levelOf(b));
      let free = 0;
      for (const group of column) {
        let y = Math.max(levelOf(group), free);
        for (const { id, height } of group.cards) {
          cards.set(id, { x: xOf(side === "out" ? depth : -depth), y, height });
          y += height + CARD_GAP;
        }
        free = y - CARD_GAP + GROUP_GAP;
      }
    }
  }

  const bottoms = [start, ...cards.values()].map((box) => box.y + box.height);
  return {
    width: xOf(after) + CARD_WIDTH,
    height: Math.max(...bottoms),
    start,
    cards,
    columns: new Map(
      Array.from({ length: before + after + 1 }, (_, i) => [
        i - before,
        xOf(i - before),
      ]),
    ),
  };
}

const THICKEST = 36;
const THINNEST = 1.5;

export interface Connector {
  id: string;
  /** an svg path */
  path: string;
  width: number;
}

/**
 * The lines between a card and its group, as thick as the part of the money
 * they stand for. They leave the card stacked, so that together they show
 * how it was split.
 */
export function connectorsOf(
  layout: MapLayout,
  group: Group,
  shareOf: (id: string) => number,
): Connector[] {
  const parent =
    group.parent === undefined ? layout.start : layout.cards.get(group.parent);
  if (parent === undefined) {
    return [];
  }
  const widths = group.cards.map(({ id }) =>
    Math.max(THINNEST, shareOf(id) * THICKEST),
  );
  const all = widths.reduce((sum, width) => sum + width, 0);
  let y = parent.y + parent.height / 2 - all / 2;
  return group.cards.flatMap(({ id }, i) => {
    const card = layout.cards.get(id);
    const near = y + widths[i] / 2;
    y += widths[i];
    if (card === undefined) {
      return [];
    }
    const far = card.y + card.height / 2;
    const [from, to] =
      group.side === "out"
        ? [
            { x: parent.x + CARD_WIDTH, y: near },
            { x: card.x, y: far },
          ]
        : [
            { x: card.x + CARD_WIDTH, y: far },
            { x: parent.x, y: near },
          ];
    const middle = (from.x + to.x) / 2;
    return {
      id,
      path: `M${from.x} ${from.y}C${middle} ${from.y} ${middle} ${to.y} ${to.x} ${to.y}`,
      width: widths[i],
    };
  });
}
