import type { ReactNode } from "react";
import { SearchList } from "@/components/search-list";
import { Command, CommandInput } from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { keepCaretKeys, useSearch } from "@/lib/use-search";

function Key({ name, children }: { name: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
        {name}
      </kbd>
      {children}
    </span>
  );
}

function Contents({ onLeave }: { onLeave: () => void }) {
  const search = useSearch({ onLeave });
  return (
    <Command label="Search" shouldFilter={false}>
      <CommandInput
        onKeyDown={keepCaretKeys}
        value={search.text}
        onValueChange={search.type}
        placeholder="Address, transaction, ledger, or name"
        enterKeyHint="search"
        // Safari on phones zooms into a field with letters below 16px
        className="h-12 font-mono text-base placeholder:font-sans sm:text-sm"
      />
      <SearchList search={search} hasExamples />
      <div className="flex items-center gap-4 border-t border-border/50 px-3 py-2 text-xs text-muted-foreground pointer-coarse:hidden">
        <Key name="enter">open</Key>
        <Key name="esc">close</Key>
        <span className="ml-auto">
          <Key name="/">from anywhere</Key>
        </span>
      </div>
    </Command>
  );
}

/** The search that opens over any page. */
export function Omnibox({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[35%] translate-y-[-35%] overflow-hidden rounded-xl! p-0 shadow-2xl sm:max-w-2xl"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">
          Find an address, a transaction, a ledger or a name
        </DialogDescription>
        <Contents onLeave={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
