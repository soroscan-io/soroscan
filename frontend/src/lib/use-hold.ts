import { useEffect, useState } from "react";

const MOST_MS = 3000; // whoever waits longer wants to read what there is

/**
 * Whether what is there already still waits for something above it. It never
 * waits again after that, or it would vanish from under its reader.
 */
export function useHold(isWaiting: boolean): boolean {
  const [isOver, setIsOver] = useState(!isWaiting);
  if (!isWaiting && !isOver) {
    setIsOver(true);
  }
  useEffect(() => {
    if (isOver) {
      return;
    }
    const timer = window.setTimeout(() => setIsOver(true), MOST_MS);
    return () => window.clearTimeout(timer);
  }, [isOver]);
  return isWaiting && !isOver;
}
