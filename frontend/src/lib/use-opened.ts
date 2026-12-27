import { useEffect, useState } from "react";
import { useLocation } from "react-router";

/** What the browser keeps along with this page in its history. */
function openedHere(): Record<string, number> {
  return window.history.state?.opened ?? {};
}

/**
 * How many times somebody asked for more of a list on this page. Whoever goes
 * on and comes back finds it as long as it was, and with it their place.
 */
export function useOpened(name: string): [number, (times: number) => void] {
  const { key } = useLocation();
  const [times, setTimes] = useState(() => openedHere()[name] ?? 0);

  // again after every step within the page, which takes the place of the last
  useEffect(() => {
    const opened = openedHere();
    if (times !== (opened[name] ?? 0)) {
      const state = {
        ...window.history.state,
        opened: { ...opened, [name]: times },
      };
      window.history.replaceState(state, "");
    }
  }, [key, name, times]);

  return [times, setTimes];
}
