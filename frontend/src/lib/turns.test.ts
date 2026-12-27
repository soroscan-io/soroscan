import { expect, test } from "vitest";
import { firstTurn, nextTurn, shuffled } from "./turns";

const ALL = Array.from({ length: 12 }, (_, index) => `logo ${index}`);

test("another order has the same ones, each once", () => {
  const rolls = [0.9, 0, 0.5, 0.2, 0.7];
  let roll = 0;
  const mixed = shuffled(ALL, () => rolls[roll++ % rolls.length]);
  expect(mixed).not.toEqual(ALL);
  expect(mixed.toSorted()).toEqual(ALL.toSorted());
  expect(shuffled(ALL).toSorted()).toEqual(ALL.toSorted());
});

test("a random number at either end is no problem", () => {
  expect(shuffled(ALL, () => 0)).toEqual(ALL);
  expect(shuffled(ALL, () => 1 - Number.EPSILON)).toEqual(ALL.toReversed());
});

test("whoever waits the longest takes the place, and the other one waits", () => {
  const first = firstTurn(ALL, 3);
  expect(first).toEqual({
    shown: ALL.slice(0, 3),
    before: [],
    waiting: ALL.slice(3),
  });
  const second = nextTurn(first, 1);
  expect(second).toEqual({
    shown: ["logo 0", "logo 3", "logo 2"],
    before: [undefined, "logo 1", undefined],
    waiting: [...ALL.slice(4), "logo 1"],
  });
  // the place next to it keeps who stood there before
  expect(nextTurn(second, 2).before).toEqual([undefined, "logo 1", "logo 2"]);
});

test("everybody gets a turn, whichever places are free", () => {
  for (const places of [[0, 1, 2], [2, 0], [1]]) {
    let turns = firstTurn(ALL, 3);
    const came = new Set<string>();
    for (let turn = 0; turn < ALL.length; turn += 1) {
      const place = places[turn % places.length];
      turns = nextTurn(turns, place);
      came.add(turns.shown[place]);
      expect([...turns.shown, ...turns.waiting].toSorted()).toEqual(
        ALL.toSorted(),
      );
    }
    const stayed = [0, 1, 2]
      .filter((place) => !places.includes(place))
      .map((place) => ALL[place]);
    expect([...came, ...stayed].toSorted()).toEqual(ALL.toSorted());
  }
});

test("where nobody waits, everybody stays", () => {
  const all = firstTurn(ALL.slice(0, 2), 3);
  expect(nextTurn(all, 0)).toBe(all);
});
