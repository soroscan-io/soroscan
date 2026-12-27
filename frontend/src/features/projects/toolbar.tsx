import type { ReactNode } from "react";
import {
  ArrowDownWideNarrow,
  LayoutGrid,
  List,
  ListFilter,
  SearchIcon,
  XIcon,
} from "lucide-react";
import type { Icon } from "@/components/icons";
import { Tip } from "@/components/tip";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { Box, Menu, OneOf } from "@/features/projects/menu";
import type { Finder } from "@/features/projects/use-choices";
import {
  isSearch,
  LONGEST_TEXT,
  sortOf,
  type View,
} from "@/lib/project-choices";
import {
  FILTERS,
  NEEDS_COUNTS,
  SORTS,
  type Filter,
  type Sort,
} from "@/lib/project-order";
import { cn } from "@/lib/utils";

const TOUCH = "(pointer: coarse)";

function SearchField({
  finder: { choices, type },
  total,
  onEnter,
}: {
  finder: Finder;
  /** missing while the list loads */
  total?: number;
  onEnter: () => void;
}) {
  return (
    <form
      role="search"
      className="basis-full sm:grow sm:basis-64"
      onSubmit={(event) => {
        event.preventDefault();
        if (window.matchMedia(TOUCH).matches) {
          // the keyboard lies over what was found
          event.currentTarget.querySelector("input")!.blur();
        } else {
          onEnter();
        }
      }}
    >
      <InputGroup className="h-10">
        <InputGroupAddon className="ps-3">
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label="Search projects"
          placeholder={
            total === undefined ? "Search projects" : `Search ${total} projects`
          }
          maxLength={LONGEST_TEXT}
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          value={choices.text}
          onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              type("");
            }
          }}
          className="h-full [&::-webkit-search-cancel-button]:hidden"
        />
        {choices.text === "" ? null : (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-sm"
              aria-label="Clear the search"
              onClick={(event) => {
                type("");
                event.currentTarget.form!.querySelector("input")!.focus();
              }}
            >
              <XIcon aria-hidden="true" />
            </InputGroupButton>
          </InputGroupAddon>
        )}
      </InputGroup>
    </form>
  );
}

function SortMenu({
  finder: { choices, choose },
  isUncounted,
}: {
  finder: Finder;
  isUncounted: boolean;
}) {
  const sort = sortOf(choices);
  const options = (Object.keys(SORTS) as Sort[])
    .filter((value) => value !== "best" || isSearch(choices))
    .map((value) => ({
      value,
      label: SORTS[value].label,
      isOff: isUncounted && NEEDS_COUNTS.includes(value),
    }));
  return (
    <Menu icon={ArrowDownWideNarrow} title="Order" label={SORTS[sort].label}>
      <OneOf
        options={options}
        chosen={sort}
        onChoose={(value) => choose({ sort: value })}
      />
    </Menu>
  );
}

function FilterMenu({
  finder: { choices, choose },
  isUncounted,
  countWith,
}: {
  finder: Finder;
  isUncounted: boolean;
  countWith: (filters: Filter[]) => number | undefined;
}) {
  const { filters } = choices;
  const names = Object.keys(FILTERS) as Filter[];
  return (
    <Menu
      icon={ListFilter}
      title="Show only"
      label={
        <>
          Filter
          {filters.length === 0 ? null : (
            <span className="grid size-5 place-items-center rounded-full bg-foreground text-xs text-background">
              {filters.length}
            </span>
          )}
        </>
      }
    >
      {names.map((filter) => {
        const isOn = filters.includes(filter);
        const without = filters.filter((other) => other !== filter);
        const withIt = names.filter(
          (name) => name === filter || filters.includes(name),
        );
        return (
          <Box
            key={filter}
            isOn={isOn}
            isOff={isUncounted && filter === "called"}
            onFlip={() => choose({ filters: isOn ? without : withIt })}
            note={() => countWith(withIt)}
          >
            {FILTERS[filter].label}
          </Box>
        );
      })}
    </Menu>
  );
}

const VIEWS: { view: View; label: string; icon: Icon }[] = [
  { view: "tiles", label: "Tiles", icon: LayoutGrid },
  { view: "list", label: "List", icon: List },
];

function ViewSwitch({ finder: { choices, show } }: { finder: Finder }) {
  return (
    <div
      role="group"
      aria-label="View"
      className="ms-auto flex gap-0.5 rounded-lg border border-border p-[3px] dark:border-input"
    >
      {VIEWS.map(({ view, label, icon: Picture }) => {
        const isShown = choices.view === view;
        return (
          <Tooltip key={view}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={label}
                aria-pressed={isShown}
                onClick={() => show(view)}
                className={cn(
                  "grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                  isShown && "bg-muted text-foreground",
                )}
              >
                <Picture className="size-4" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <Tip>{label}</Tip>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Everything that decides which projects are shown, and how. */
export function Toolbar({
  finder,
  total,
  isUncounted,
  countWith,
  onEnter,
  children,
}: {
  finder: Finder;
  /** of all projects; missing while the list loads */
  total?: number;
  /** whether nobody knows how often they are called */
  isUncounted: boolean;
  /** how many are left with other filters, if anybody can tell */
  countWith: (filters: Filter[]) => number | undefined;
  onEnter: () => void;
  /** what stands below it */
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <SearchField finder={finder} total={total} onEnter={onEnter} />
        <SortMenu finder={finder} isUncounted={isUncounted} />
        <FilterMenu
          finder={finder}
          isUncounted={isUncounted}
          countWith={countWith}
        />
        <ViewSwitch finder={finder} />
      </div>
      {children}
    </div>
  );
}
