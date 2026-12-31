import { useEffect, useMemo, useRef, useState } from "react";
import {
  useLocation,
  useNavigationType,
  useSearchParams,
  type NavigateOptions,
} from "react-router";
import {
  keptText,
  loadView,
  readChoices,
  saveView,
  writeChoices,
  type Choices,
  type View,
} from "@/lib/project-choices";
import { secretIn } from "@/lib/search";
import type { Problem } from "@/lib/search-problem";

export interface Finder {
  choices: Choices;
  /** why what was typed is gone again */
  removed?: Problem;
  type: (text: string) => void;
  /** takes a step that back undoes */
  choose: (change: Partial<Choices>) => void;
  show: (view: View) => void;
  /** writes down what was typed, for whoever leaves and comes back */
  keep: () => void;
}

const PAUSE = 200; // ms, since browsers refuse an address that changes with every key

/** What somebody chose to see, all of which stands in the address. */
export function useChoices(): Finder {
  const [params, setParams] = useSearchParams();
  const { key } = useLocation();
  const isTyping = useNavigationType() === "REPLACE";
  const [usualView, setUsualView] = useState(loadView);
  const kept = useMemo(
    () => readChoices(params, usualView),
    [params, usualView],
  );
  const [text, setText] = useState(kept.text);
  const [removed, setRemoved] = useState<Problem>();
  const [seen, setSeen] = useState({ key, text: kept.text });
  const choices = useMemo(() => ({ ...kept, text }), [kept, text]);
  const isBehind = keptText(text).trim() !== kept.text.trim();
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);

  if (seen.key !== key) {
    setSeen({ key, text: kept.text });
    // somebody went back or followed a link. While they type, the field is
    // ahead of the address
    if (!isTyping && seen.text !== kept.text) {
      setText(kept.text);
      setRemoved(undefined);
    }
  }

  useEffect(() => {
    if (!isBehind) {
      return;
    }
    pause.current = setTimeout(
      () => setParams(writeChoices(params, choices), { replace: true }),
      PAUSE,
    );
    return () => clearTimeout(pause.current);
  }, [isBehind, params, choices, setParams]);

  function write(next: Choices, options?: NavigateOptions) {
    clearTimeout(pause.current); // it would write the choices of before
    setParams(writeChoices(params, next), options);
  }

  return {
    choices,
    removed,
    type: (next) => {
      const secret = secretIn(next);
      // off the screen at once, and only the warning stays
      setText(secret === undefined ? next : "");
      setRemoved(secret);
    },
    choose: (change) => {
      const next = { ...choices, ...change };
      setText(next.text);
      write(next);
    },
    show: (view) => {
      saveView(view);
      setUsualView(view);
      write({ ...choices, view }, { replace: true });
    },
    keep: () => {
      if (isBehind) {
        write(choices, { replace: true });
      }
    },
  };
}
