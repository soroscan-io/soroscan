import { use, useEffect, useState } from "react";
import { chainNow } from "@/lib/clock";
import { Paused } from "@/lib/paused";

/**
 * Shared clock aligned to wall-clock second boundaries, so relative ages
 * and the ledger ring flip exactly when a real second rolls over (ledger
 * close times are whole seconds). Re-syncs immediately when the tab
 * becomes visible after background throttling, and stands still while the
 * page is paused.
 */
export function useNow(): number {
  const [now, setNow] = useState(() => chainNow());
  const isPaused = use(Paused);

  useEffect(() => {
    if (isPaused) {
      return;
    }
    let timer: number;

    function schedule() {
      timer = window.setTimeout(
        () => {
          setNow(chainNow());
          schedule();
        },
        1000 - (chainNow() % 1000) + 5, // land just past the chain-time boundary
      );
    }

    function onVisibility() {
      if (document.visibilityState === "visible") {
        setNow(chainNow());
      }
    }

    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isPaused]);

  return now;
}
