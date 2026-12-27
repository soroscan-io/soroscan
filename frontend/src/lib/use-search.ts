import { useMemo, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router";
import { useLabels, type ReportedWebsite } from "@/lib/labels";
import { WELL_KNOWN } from "@/lib/market";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK, appPath, networkUrl } from "@/lib/network";
import { saveRecent } from "@/lib/recent-searches";
import {
  classifySearch,
  searchTargetPath,
  type Destination,
} from "@/lib/search";
import { optionsFor } from "@/lib/search-options";
import { PAGE_WITHOUT_IT, type Problem } from "@/lib/search-problem";

export interface Search {
  text: string;
  type: (text: string) => void;
  options: Destination[];
  problem?: Problem;
  website?: ReportedWebsite;
  go: (found: Destination) => void;
}

/** For a search field, whose list would take the keys that move the caret. */
export function keepCaretKeys(event: KeyboardEvent) {
  if (event.key === "Home" || event.key === "End") {
    event.stopPropagation();
  }
}

/** What a search field holds, what that means, and where it leads. */
export function useSearch({
  start = "",
  onLeave,
}: {
  start?: string;
  onLeave?: () => void;
}): Search {
  const navigate = useNavigate();
  const labels = useLabels();
  const [text, setText] = useState(start);
  const [removed, setRemoved] = useState<Problem>();
  const { options, problem, website } = useMemo(
    () => optionsFor(text, labels, hasMarket(ACTIVE_NETWORK) ? WELL_KNOWN : []),
    [text, labels],
  );

  function type(next: string) {
    const target = classifySearch(next);
    const isSecret =
      target.type === "unknown" && target.problem.kind in PAGE_WITHOUT_IT;
    // off the screen at once, and only the warning stays
    setText(isSecret ? "" : next);
    setRemoved(isSecret ? target.problem : undefined);
  }

  function go(found: Destination) {
    const path = searchTargetPath(found);
    setText("");
    onLeave?.();
    if (found.network !== undefined && found.network !== ACTIVE_NETWORK) {
      const { hostname } = window.location;
      window.location.assign(
        networkUrl({ hostname, pathname: path, search: "" }, found.network),
      );
      return;
    }
    saveRecent(found);
    void navigate(appPath(path));
  }

  return {
    text,
    type,
    options: text.trim() === "" ? [] : options,
    problem: removed ?? (text.trim() === "" ? undefined : problem),
    website,
    go,
  };
}
