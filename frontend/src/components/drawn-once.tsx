import type { ReactNode } from "react";
import { useSeen } from "@/lib/use-seen";
import { cn } from "@/lib/utils";

/** Draws what is in it once, when it comes onto the screen. */
export function DrawnOnce({
  className,
  children,
}: {
  /** how: across, or growing from its start */
  className: "draws-across" | "grows";
  children: ReactNode;
}) {
  const [watch, isSeen] = useSeen<HTMLSpanElement>();
  return (
    <span
      ref={watch}
      data-unseen={isSeen ? undefined : ""}
      className={cn(
        "block",
        className,
        className === "draws-across" && "absolute inset-0",
      )}
    >
      {children}
    </span>
  );
}
