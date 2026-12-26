import { useEffect, useRef, useState } from "react";
import { Command } from "cmdk";
import { SearchIcon } from "lucide-react";
import { SearchList } from "@/components/search-list";
import { keepCaretKeys, useSearch } from "@/lib/use-search";
import { cn } from "@/lib/utils";

const OPENING_KEYS = ["ArrowDown", "ArrowUp", "Enter"];

/** The search field of a page, with its list right below it. */
export function SearchBox({
  start = "",
  className,
}: {
  /** what stands in it at first */
  start?: string;
  className?: string;
}) {
  const [isOpen, setOpen] = useState(false);
  const search = useSearch({ start, onLeave: () => setOpen(false) });
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const list = field.current?.getAttribute("aria-controls") ?? "";
    // the library says it is open even where it is not on the page
    field.current?.setAttribute(
      "aria-expanded",
      String(document.getElementById(list) !== null),
    );
  });
  return (
    <Command
      role="search"
      label="Search"
      shouldFilter={false}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) {
          setOpen(false);
        }
      }}
      onKeyDown={({ key }) => {
        if (key === "Escape") {
          setOpen(false);
        } else if (OPENING_KEYS.includes(key)) {
          setOpen(true);
        }
      }}
      className={cn("relative text-left", className)}
    >
      <SearchIcon
        className="pointer-events-none absolute start-4 top-4 size-4 text-muted-foreground"
        aria-hidden="true"
      />
      <Command.Input
        ref={field}
        onKeyDown={keepCaretKeys}
        value={search.text}
        onValueChange={(text) => {
          search.type(text);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder="Address, transaction, ledger, or name"
        enterKeyHint="search"
        // Safari on phones zooms into a field with letters below 16px
        className="h-12 w-full rounded-lg border bg-card ps-11 pe-4 font-mono text-base outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm"
      />
      {isOpen ? (
        <SearchList
          search={search}
          className="absolute inset-x-0 top-full z-20 mt-2 rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
        />
      ) : null}
    </Command>
  );
}
