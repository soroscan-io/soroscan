import { useState, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { CheckIcon } from "lucide-react";
import type { Icon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const ITEM =
  "flex cursor-default items-center gap-2.5 rounded-sm px-2 py-1.5 outline-hidden select-none data-disabled:opacity-50 data-highlighted:bg-muted pointer-coarse:py-2.5";

/** A button of the toolbar, and what hangs from it. */
export function Menu({
  icon: Picture,
  label,
  title,
  children,
}: {
  icon: Icon;
  label: ReactNode;
  /** what the menu is for, for whoever cannot see the button */
  title: string;
  children: ReactNode;
}) {
  // the focus comes back to the button, which only somebody with a keyboard
  // has to see
  const [isPointed, setIsPointed] = useState(false);
  return (
    // the page behind it stays in use, and keeps its scrollbar
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="outline"
          onKeyDown={() => setIsPointed(false)}
          onBlur={() => setIsPointed(false)}
          className={cn(
            "h-10 gap-2 px-3 font-normal max-[22rem]:px-2.5",
            isPointed && "border-border! ring-0! dark:border-input!",
          )}
        >
          <Picture
            className="text-muted-foreground max-[22rem]:hidden"
            aria-hidden="true"
          />
          <span className="sr-only">{title}: </span>
          {label}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          aria-label={title}
          onPointerUp={() => setIsPointed(true)}
          onKeyDown={() => setIsPointed(false)}
          className="z-50 min-w-52 rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Things of which one is always chosen. */
export function OneOf<Value extends string>({
  options,
  chosen,
  onChoose,
}: {
  options: { value: Value; label: string; isOff?: boolean }[];
  chosen: Value;
  onChoose: (value: Value) => void;
}) {
  return (
    <DropdownMenu.RadioGroup
      value={chosen}
      onValueChange={(value) => onChoose(value as Value)}
    >
      {options.map(({ value, label, isOff }) => (
        <DropdownMenu.RadioItem
          key={value}
          value={value}
          disabled={isOff}
          className={ITEM}
        >
          {label}
          <DropdownMenu.ItemIndicator className="ms-auto">
            <CheckIcon className="size-4" aria-hidden="true" />
          </DropdownMenu.ItemIndicator>
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
  );
}

/** Something that is on or off. The menu stays open for the next one. */
export function Box({
  isOn,
  isOff,
  onFlip,
  note,
  children,
}: {
  isOn: boolean;
  /** whether it cannot be used right now */
  isOff?: boolean;
  onFlip: () => void;
  /** what stands at its far end, worked out only while the menu is open */
  note: () => ReactNode;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.CheckboxItem
      checked={isOn}
      disabled={isOff}
      onCheckedChange={onFlip}
      onSelect={(event) => event.preventDefault()}
      className={ITEM}
    >
      <span
        className={cn(
          "grid size-4 place-items-center rounded-sm border border-muted-foreground",
          isOn && "border-foreground bg-foreground text-background",
        )}
      >
        <DropdownMenu.ItemIndicator>
          <CheckIcon className="size-3" strokeWidth={3} aria-hidden="true" />
        </DropdownMenu.ItemIndicator>
      </span>
      {children}
      <span className="ms-auto ps-6 text-muted-foreground">{note()}</span>
    </DropdownMenu.CheckboxItem>
  );
}
