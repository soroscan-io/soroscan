import type { MouseEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** Opens the rest of a list that starts short, or closes it again. */
export function ShowMore({
  onClick,
  children,
}: {
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <Button variant="outline" className="mt-3 scroll-my-24" onClick={onClick}>
      {children}
    </Button>
  );
}
