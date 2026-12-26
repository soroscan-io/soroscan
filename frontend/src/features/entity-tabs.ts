import { useSearchParams } from "react-router";

export const TAB_PILL =
  "flex-none rounded-lg px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground data-[state=active]:bg-foreground data-[state=active]:text-background dark:data-[state=active]:bg-foreground dark:data-[state=active]:text-background data-[state=active]:shadow-none";

const TAB_PARAM = "tab";

/**
 * The open tab, kept in the url so a link carries it. The first tab is the
 * default: it owns the bare url, and an unknown name falls back to it.
 */
export function useTabParam(tabs: string[]): [string, (tab: string) => void] {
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
    // switching tabs is not a step in the reader's journey, so back leaves
    // the page rather than walking the tabs they opened
    setParams(next, { replace: true });
  }

  return [tabs.includes(asked) ? asked : defaultTab, open];
}
