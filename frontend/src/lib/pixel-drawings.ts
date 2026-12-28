/** A picture made of squares, like the faces of addresses. */
export interface Art {
  rows: boolean[][];
  /** any css color, for the one a class cannot name */
  color?: string;
  className?: string;
}

function drawn(rows: string[]): boolean[][] {
  return rows.map((row) => [...row].map((cell) => cell === "#"));
}

export const CHECK = drawn([
  ".......",
  "......#",
  ".....##",
  "#...##.",
  "##.##..",
  ".###...",
  "..#....",
]);

export const CROSS = drawn([
  "##...##",
  "###.###",
  ".#####.",
  "..###..",
  ".#####.",
  "###.###",
  "##...##",
]);

const QUESTION = drawn([
  "..###..",
  ".#...#.",
  ".....#.",
  "...##..",
  "...#...",
  ".......",
  "...#...",
]);

export const ATTENTION = drawn([
  "..###..",
  "..###..",
  "..###..",
  "...#...",
  ".......",
  "..###..",
  "..###..",
]);

export const KEY = drawn([
  "..###..",
  ".##.##.",
  "..###..",
  "...#...",
  "...###.",
  "...#...",
  "...##..",
]);

export const COIN = drawn([
  "..###..",
  ".#####.",
  "###.###",
  "##...##",
  "###.###",
  ".#####.",
  "..###..",
]);

/** Entries below each other, as in a book that keeps accounts. */
export const ENTRIES = drawn([
  "##.####",
  ".......",
  "##.###.",
  ".......",
  "##.####",
  ".......",
  "##.##..",
]);

/** Amounts beside each other, for what is counted over time. */
export const BARS = drawn([
  "......#",
  "..#...#",
  "..#.#.#",
  "#.#.#.#",
  "#.#.#.#",
  "#.#.#.#",
  "#.#.#.#",
]);

/** Blocks that are joined to each other, for what people build. */
export const BLOCKS = drawn([
  "###.###",
  "#.###.#",
  "###.###",
  ".#...#.",
  "###.###",
  "#.###.#",
  "###.###",
]);

/** A lattice, which signatures against quantum computers are built on. */
export const LATTICE = drawn([
  "...#...",
  "..#.#..",
  ".#.#.#.",
  "#.#.#.#",
  ".#.#.#.",
  "..#.#..",
  "...#...",
]);

export const WAITING = drawn([
  ".......",
  ".......",
  ".......",
  "#..#..#",
  ".......",
  ".......",
  ".......",
]);

/** For what does not exist, or cannot be told. */
export const UNKNOWN: Art = {
  rows: QUESTION,
  className: "text-muted-foreground",
};
