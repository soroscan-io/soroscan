import { useEffect, useRef, useState } from "react";
import type { Side } from "@/lib/flow/parties";
import {
  followLargest,
  type Origin,
  type Reached,
  type Step,
} from "@/lib/flow/trail";

/**
 * Follows the largest amounts by itself and shows the trail as it grows,
 * until it ends or the reader does something else.
 */
export function useFollowing(show: (steps: Step[]) => void) {
  const [following, setFollowing] = useState<Side>();
  const run = useRef(0);
  useEffect(() => () => void (run.current += 1), []);

  function stop() {
    run.current += 1;
    setFollowing(undefined);
  }

  async function follow(
    steps: Step[],
    origin: Origin,
    side: Side,
    reach: (steps: Step[], index: number) => Promise<Reached>,
  ) {
    stop();
    const thisRun = run.current;
    setFollowing(side);
    try {
      for await (const next of followLargest(steps, origin, side, reach)) {
        if (run.current !== thisRun) {
          return;
        }
        show(next);
      }
    } catch {
      // the account that could not be loaded says so in its own place
    }
    if (run.current === thisRun) {
      setFollowing(undefined);
    }
  }

  return { following, follow, stop };
}
