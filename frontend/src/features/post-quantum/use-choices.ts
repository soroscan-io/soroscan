import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { readChoices, writeChoices, type Choices } from "@/lib/post-quantum";
import type { PostQuantumKind } from "@/lib/signature-kinds";
import { secretIn } from "@/lib/search";
import type { Problem } from "@/lib/search-problem";

const PAUSE = 200; // ms, since browsers refuse an address that changes with every key

/** What somebody chose to see, all of which stands in the address. */
export function useChoices() {
  const [params, setParams] = useSearchParams();
  const kept = readChoices(params);
  const [text, setText] = useState(kept.text);
  const [removed, setRemoved] = useState<Problem>();
  const choices: Choices = { ...kept, text };
  const address = writeChoices(params, choices).toString();
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (address === params.toString()) {
      return;
    }
    pause.current = setTimeout(
      () => setParams(address, { replace: true }),
      PAUSE,
    );
    return () => clearTimeout(pause.current);
  }, [address, params, setParams]);

  return {
    choices,
    /** why what was typed is gone again */
    removed,
    type: (next: string) => {
      const secret = secretIn(next);
      setText(secret === undefined ? next : "");
      setRemoved(secret);
    },
    pick: (kinds: PostQuantumKind[]) => {
      clearTimeout(pause.current); // it would write the kinds of before
      setParams(writeChoices(params, { text, kinds }), { replace: true });
    },
  };
}
