import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The picture of a page once more, large and faint behind the end of its
 * title. The box it stands in has to be positioned.
 */
export function Backdrop({
  isFine = false,
  children,
}: {
  /** whether it has many small parts, each as bright as it wants to be */
  isFine?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      // reaches up to the header, and is gone before the numbers begin
      className={cn(
        "pointer-events-none absolute end-0 -top-6 bottom-0 -z-10 w-48 overflow-hidden mask-l-from-20% mask-l-to-95% mask-b-from-50% mask-b-to-100% sm:-top-8 sm:w-64",
        isFine ? "lg:w-96" : "opacity-[0.08] dark:opacity-10",
      )}
    >
      <span className="absolute end-0 -top-4">{children}</span>
    </span>
  );
}
