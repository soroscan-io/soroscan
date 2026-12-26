import { useSyncExternalStore } from "react";

const KEY = "exact-times";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// storage can be blocked, and then the choice holds until the page is left
let isExact = readChoice();

function readChoice(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

function toggle() {
  isExact = !isExact;
  try {
    if (isExact) {
      localStorage.setItem(KEY, "");
    } else {
      localStorage.removeItem(KEY);
    }
  } catch {
    // see above
  }
  listeners.forEach((listener) => listener());
}

/** Whether lists show the exact time instead of how long ago, and a switch. */
export function useExactTimes(): [isExact: boolean, toggle: () => void] {
  return [useSyncExternalStore(subscribe, () => isExact), toggle];
}
