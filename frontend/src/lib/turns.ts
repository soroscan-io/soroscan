/** The same ones in an order that nobody can guess. */
export function shuffled<T>(
  items: readonly T[],
  random: () => number = Math.random,
): T[] {
  const left = [...items];
  return items.map(() => left.splice(Math.floor(random() * left.length), 1)[0]);
}

/** Many that share a few places, and take turns in them. */
export interface Turns<T> {
  /** who stands in each place */
  shown: T[];
  /** who stood there before, where that was somebody else */
  before: (T | undefined)[];
  /** the next one goes first */
  waiting: T[];
}

export function firstTurn<T>(items: readonly T[], places: number): Turns<T> {
  return {
    shown: items.slice(0, places),
    before: [],
    waiting: items.slice(places),
  };
}

/** Whoever waits the longest takes a place, and whoever stood there waits. */
export function nextTurn<T>(turns: Turns<T>, place: number): Turns<T> {
  const { shown, before, waiting } = turns;
  const [next, ...others] = waiting;
  return next === undefined
    ? turns
    : {
        shown: shown.with(place, next),
        before: shown.map((one, at) => (at === place ? one : before[at])),
        waiting: [...others, shown[place]],
      };
}
