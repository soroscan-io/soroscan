import { useState, type FocusEvent } from "react";
import { useSearchParams } from "react-router";

export const TAB_PILL =
  "flex-none rounded-lg px-3 py-1.5 max-[27rem]:px-2 max-[24.3rem]:px-1.25 text-muted-foreground hover:bg-muted hover:text-foreground dark:hover:text-foreground data-[state=active]:bg-foreground data-[state=active]:text-background dark:data-[state=active]:bg-foreground dark:data-[state=active]:text-background data-[state=active]:shadow-none forced-colors:data-[state=active]:forced-color-adjust-none forced-colors:data-[state=active]:bg-[Highlight]! forced-colors:data-[state=active]:text-[HighlightText]! in-data-pressed:focus-visible:border-transparent in-data-pressed:focus-visible:outline-none in-data-pressed:focus-visible:ring-0";

/**
 * For the list around the tabs. A tab gives itself the focus when it is
 * pressed, which to the browser looks like the keyboard, so that every tab
 * that is clicked would get the ring meant for the keyboard.
 */
export function usePressed() {
  const [isPressed, setIsPressed] = useState(false);
  return {
    "data-pressed": isPressed ? "" : undefined,
    onPointerDown: () => setIsPressed(true),
    onKeyDown: () => setIsPressed(false),
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setIsPressed(false);
      }
    },
  };
}

export const TAB_PARAM = "tab";

/**
 * The open tab, kept in the url so a link carries it. The first tab is the
 * default: it owns the bare url, and an unknown name falls back to it.
 */
export function useTabParam(
  tabs: string[],
  /** whether back returns to the tab before, where each is a place of its own */
  areSteps = false,
): [string, (tab: string) => void] {
  const [params, setParams] = useSearchParams();
  const [defaultTab] = tabs;
  const asked = params.get(TAB_PARAM) ?? defaultTab;

  function open(tab: string) {
    const next = new URLSearchParams(params);
    if (tab === defaultTab) {
      next.delete(TAB_PARAM);
    } else {
      next.set(TAB_PARAM, tab);
    }
    // the sides of one thing are no steps in the reader's journey, so back
    // leaves the page rather than walking the tabs they opened
    setParams(next, { replace: !areSteps });
  }

  return [tabs.includes(asked) ? asked : defaultTab, open];
}
