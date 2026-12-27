import { classifySearch, isExact, searchTargetPath } from "@/lib/search";

/** What is in the way where no project is left. */
export type Obstacle =
  /** others fit, and stand in other groups */
  | { kind: "group"; others: number }
  /** others would fit without the filters */
  | { kind: "filters"; others: number }
  /** it has a page of its own, but no project */
  | { kind: "unowned"; word: string; path: string }
  | { kind: "text" };

const OWN_PAGES = new Map([
  ["account", "account"],
  ["contract", "contract"],
  ["asset", "token"],
]);

export function obstacleFor(
  text: string,
  /** how many fit in all groups */
  elsewhere: number,
  /** how many of all would fit without the filters */
  unfiltered: number,
): Obstacle {
  if (elsewhere > 0) {
    return { kind: "group", others: elsewhere };
  }
  if (unfiltered > 0) {
    return { kind: "filters", others: unfiltered };
  }
  const target = classifySearch(text);
  const word = OWN_PAGES.get(target.type);
  return target.type !== "unknown" && word !== undefined && isExact(target)
    ? { kind: "unowned", word, path: searchTargetPath(target) }
    : { kind: "text" };
}

export function titleOf(obstacle: Obstacle, group: string): string {
  switch (obstacle.kind) {
    case "group":
      return `Nothing in ${group} matches`;
    case "filters":
      return "Nothing matches with these filters";
    case "unowned":
      return `No project in the list has this ${obstacle.word}`;
    case "text":
      return "No project matches";
  }
}
