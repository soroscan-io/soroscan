import type { ReactNode } from "react";

/** What to know before trusting the rest, in the only box a page has. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg bg-amber-500/10 px-4 py-3 text-amber-800 dark:text-amber-400">
      {children}
    </p>
  );
}
