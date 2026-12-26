import { useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Tip } from "@/components/tip";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * Explains a label or a number in a few words, to whoever points at it,
 * reaches it with the keyboard, or presses it.
 */
export function InfoHint({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const closes = useRef(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          ref={button}
          type="button"
          aria-label="What is this?"
          // a tooltip closes when it is pressed, but a touch screen has no
          // other way to open one, and a mouse is still on it afterwards
          onPointerDown={(event) => {
            const isMouse = event.pointerType === "mouse";
            closes.current = open && !isMouse;
            if (isMouse) {
              event.preventDefault();
            }
          }}
          onClick={(event) => {
            event.preventDefault();
            setOpen(!closes.current);
            closes.current = false;
          }}
          className="touchable inline-flex text-muted-foreground/80 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Info className="size-3.5" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <Tip
        className="max-w-64"
        onPointerDownOutside={(event) => {
          if (button.current?.contains(event.target as Node)) {
            event.preventDefault();
          }
        }}
      >
        {children}
      </Tip>
    </Tooltip>
  );
}
