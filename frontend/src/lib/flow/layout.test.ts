import { expect, test } from "vitest";
import { CARD_WIDTH, connectorsOf, layoutMap, type Group } from "./layout";

const group = (
  depth: number,
  side: Group["side"],
  ids: string[],
  parent?: string,
): Group => ({
  parent,
  side,
  depth,
  cards: ids.map((id) => ({ id, height: 60 })),
});

const FIRST_HOPS = [
  group(1, "in", ["in1", "in2"]),
  group(1, "out", ["a", "b", "c"]),
];

const GROUPS = [
  ...FIRST_HOPS,
  // opened in another order than they stand on the map
  group(2, "out", ["c1", "c2", "c3"], "c"),
  group(2, "out", ["a1", "a2", "a3", "a4"], "a"),
  group(3, "out", ["c2x"], "c2"),
];

test("money comes in on the left and goes out on the right", () => {
  const { cards, start, columns } = layoutMap(80, GROUPS);
  const x = (id: string) => cards.get(id)!.x;
  expect(x("in1")).toBe(0);
  expect(x("in1") + CARD_WIDTH).toBeLessThan(start.x);
  expect(start.x + CARD_WIDTH).toBeLessThan(x("a"));
  expect(x("a") + CARD_WIDTH).toBeLessThan(x("a1"));
  expect(x("a1") + CARD_WIDTH).toBeLessThan(x("c2x"));
  expect([...columns]).toEqual([
    [-1, x("in1")],
    [0, start.x],
    [1, x("a")],
    [2, x("a1")],
    [3, x("c2x")],
  ]);
});

test("a group starts level with its card, or right under the group above", () => {
  const { cards, start } = layoutMap(80, GROUPS);
  const y = (id: string) => cards.get(id)!.y;
  expect(y("a")).toBe(start.y);
  expect(y("a1")).toBe(y("a"));
  expect(y("c1")).toBeGreaterThan(y("a4") + 60);
  expect(y("c2x")).toBe(y("c2"));
});

test("opening a card leaves everything else where it was", () => {
  const before = layoutMap(80, FIRST_HOPS);
  const after = layoutMap(80, GROUPS);
  for (const [id, box] of before.cards) {
    expect(after.cards.get(id)).toEqual(box);
  }
});

test("no two cards overlap, and all of them are on the map", () => {
  const { cards, start, width, height } = layoutMap(80, GROUPS);
  const boxes = [start, ...cards.values()];
  expect(boxes).toHaveLength(14);
  for (const [i, a] of boxes.entries()) {
    expect(a.x).toBeGreaterThanOrEqual(0);
    expect(a.y).toBeGreaterThanOrEqual(0);
    expect(a.x + CARD_WIDTH).toBeLessThanOrEqual(width);
    expect(a.y + a.height).toBeLessThanOrEqual(height);
    for (const b of boxes.slice(i + 1)) {
      const apart =
        a.x !== b.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      expect(apart).toBe(true);
    }
  }
});

test("an account without any payments still has its place", () => {
  expect(layoutMap(80, [])).toMatchObject({
    width: CARD_WIDTH,
    height: 80,
    start: { x: 0, y: 0 },
  });
});

test("lines run from edge to edge, thicker for a larger part", () => {
  const layout = layoutMap(80, GROUPS);
  const shares: Record<string, number> = { a: 0.75, b: 0.25, c: 0 };
  const lines = connectorsOf(layout, GROUPS[1], (id) => shares[id]);
  expect(lines.map((line) => line.id)).toEqual(["a", "b", "c"]);
  expect(lines[0].width).toBe(3 * lines[1].width);
  // even the smallest payment has a line that can be seen
  expect(lines[2].width).toBeGreaterThan(1);

  const { start, cards } = layout;
  const a = cards.get("a")!;
  expect(lines[0].path.startsWith(`M${start.x + CARD_WIDTH} `)).toBe(true);
  expect(lines[0].path.endsWith(`${a.x} ${a.y + 30}`)).toBe(true);

  const [incoming] = connectorsOf(layout, GROUPS[0], () => 1);
  const in1 = cards.get("in1")!;
  expect(incoming.path.startsWith(`M${in1.x + CARD_WIDTH} ${in1.y + 30}`)).toBe(
    true,
  );
});
