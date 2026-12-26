import { useEffect, useState, useSyncExternalStore } from "react";
import { useIsFetching } from "@tanstack/react-query";
import { CloudOff, Hourglass } from "lucide-react";

function watchConnection(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

const SLOW_MS = 8000;

/** Whether something has been missing on the page for longer than usual. */
function useIsSlow(): boolean {
  const isWaiting =
    useIsFetching({ predicate: ({ state }) => state.status === "pending" }) > 0;
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    if (!isWaiting) {
      return;
    }
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [isWaiting]);
  return isSlow;
}

/** Says once for the whole page why nothing comes in, or comes in slowly. */
export function ConnectionNotice() {
  const isOnline = useSyncExternalStore(
    watchConnection,
    () => navigator.onLine,
  );
  const isSlow = useIsSlow();
  const Icon = isOnline ? Hourglass : CloudOff;
  return (
    // the place of the message is always there, or it would not be read out
    <div
      role="status"
      className="fixed bottom-4 left-4 z-30 max-w-[calc(100vw-7rem)] sm:max-w-md"
    >
      {isOnline && !isSlow ? null : (
        <p className="flex items-start gap-2.5 rounded-lg border border-border bg-popover px-3.5 py-2.5 text-popover-foreground shadow-lg">
          <Icon
            className="mt-[0.2rem] size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          {isOnline
            ? "Still loading. The public servers behind this page are slow right now."
            : "You are offline. This page goes on by itself once you are back."}
        </p>
      )}
    </div>
  );
}
