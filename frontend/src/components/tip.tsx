import type { ComponentProps } from "react";
import { TooltipContent } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The words of every tooltip, which keep clear of the edges of the screen. */
export function Tip({
  className,
  ...props
}: ComponentProps<typeof TooltipContent>) {
  return (
    <TooltipContent
      collisionPadding={8}
      className={cn("text-sm", className)}
      {...props}
    />
  );
}
