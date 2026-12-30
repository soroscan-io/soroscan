import { useSearchParams } from "react-router";
import { TAB_PARAM } from "@/features/entity-tabs";

export const HISTORY_TAB = "history";

const PARAM = "show";
const CODE_CHANGES = "code-changes";

/** Whether the history shows only what changed the code, and ways to both. */
export function useHistoryFilter() {
  const [params] = useSearchParams();
  function hrefTo(isCodeOnly: boolean): string {
    const next = new URLSearchParams(params);
    next.set(TAB_PARAM, HISTORY_TAB);
    next.delete(PARAM);
    if (isCodeOnly) {
      next.set(PARAM, CODE_CHANGES);
    }
    return `?${next.toString()}`;
  }
  return { isCodeOnly: params.get(PARAM) === CODE_CHANGES, hrefTo };
}
