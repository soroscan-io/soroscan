import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** Opens the rest of a list that starts short. */
export function ShowMore({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button variant="outline" className="mt-3" onClick={onClick}>
      {children}
    </Button>
  );
}
