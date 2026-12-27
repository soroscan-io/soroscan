import { useEffect, useState } from "react";
import { useLocation } from "react-router";

/** What the browser keeps along with this page in its history. */
function openedHere(): string[] {
  return window.history.state?.opened ?? [];
}

/**
 * Whether somebody opened a list on this page. Whoever goes on and comes back
 * finds it open, and with it the place where they were.
 */
export function useOpened(name: string): [boolean, (isOpen: boolean) => void] {
  const { key } = useLocation();
  const [isOpen, setIsOpen] = useState(() => openedHere().includes(name));

  // again after every step within the page, which takes the place of the last
  useEffect(() => {
    const opened = openedHere();
    if (isOpen !== opened.includes(name)) {
      const others = opened.filter((other) => other !== name);
      const state = {
        ...window.history.state,
        opened: isOpen ? [...others, name] : others,
      };
      window.history.replaceState(state, "");
    }
  }, [key, name, isOpen]);

  return [isOpen, setIsOpen];
}
