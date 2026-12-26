import type { ReactNode } from "react";

/**
 * The picture of a page once more, large and faint behind the end of its
 * title. The box it stands in has to be positioned.
 */
export function Backdrop({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      // reaches up to the header, and is gone before the numbers begin
      className="pointer-events-none absolute end-0 -top-6 bottom-0 -z-10 w-48 overflow-hidden mask-l-from-20% mask-l-to-95% mask-b-from-50% mask-b-to-100% opacity-[0.08] sm:-top-8 sm:w-64 dark:opacity-10"
    >
      <span className="absolute end-0 -top-4">{children}</span>
    </span>
  );
}
