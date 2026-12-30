import { isProjectId } from "@/lib/labels";
import { readPlace } from "@/lib/ledger-place";
import {
  classifySearch,
  type Destination,
  type SearchTarget,
} from "@/lib/search";

const KEY = "soroscan.recent-searches";
const MOST = 5;

// storage is writable same-origin state: read every entry like something
// typed, and drop what no longer leads anywhere
function readEntry(entry: unknown): Destination | SearchTarget {
  const { type, value } = (entry ?? {}) as Record<string, unknown>;
  if (type === "project" && isProjectId(value)) {
    return { type, value };
  }
  const text = typeof value === "string" ? value : "";
  return readPlace(text) === undefined
    ? classifySearch(text)
    : { type: "tx", value: text };
}

/** A project among them can have left the list in the meantime. */
export function loadRecents(): Destination[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map(readEntry)
      .filter((target) => target.type !== "unknown")
      .slice(0, MOST);
  } catch {
    return [];
  }
}

export function saveRecent({ type, value }: Destination) {
  try {
    const next = [
      { type, value },
      ...loadRecents().filter(
        (recent) => recent.type !== type || recent.value !== value,
      ),
    ];
    localStorage.setItem(KEY, JSON.stringify(next.slice(0, MOST)));
  } catch {
    // storage unavailable; recents are a convenience only
  }
}
