import { classifySearch, type Found } from "@/lib/search";

const KEY = "soroscan.recent-searches";
const MOST = 5;

export function loadRecents(): Found[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(parsed)) {
      return [];
    }
    // storage is writable same-origin state: read every entry like something
    // typed, and drop what no longer leads anywhere
    return parsed
      .map((entry) => {
        const value = (entry as { value?: unknown } | null)?.value;
        return classifySearch(typeof value === "string" ? value : "");
      })
      .filter((target) => target.type !== "unknown")
      .slice(0, MOST);
  } catch {
    return [];
  }
}

export function saveRecent({ type, value }: Found) {
  try {
    const next = [
      { type, value },
      ...loadRecents().filter((recent) => recent.value !== value),
    ];
    localStorage.setItem(KEY, JSON.stringify(next.slice(0, MOST)));
  } catch {
    // storage unavailable; recents are a convenience only
  }
}
