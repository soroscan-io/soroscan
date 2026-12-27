import type { MouseEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ShortList } from "@/lib/use-short-list";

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

/** The same for the rows of a table, where there are more than the first few. */
export function ShowRest({
  list: { shown, next, total, isLong, open, close },
}: {
  list: ShortList;
}) {
  if (!isLong) {
    return null;
  }
  return shown === total ? (
    <ShowMore onClick={close}>Show fewer</ShowMore>
  ) : (
    <ShowMore onClick={open}>
      Show {next} more{shown + next < total ? ` of ${total}` : null}
    </ShowMore>
  );
}
