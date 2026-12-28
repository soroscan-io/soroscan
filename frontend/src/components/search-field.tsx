import { SearchIcon, XIcon } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { LONGEST_TEXT } from "@/lib/project-choices";

const TOUCH = "(pointer: coarse)";

/** Searches in the list below it, while somebody types. */
export function SearchField({
  label,
  placeholder = label,
  text,
  onType,
  onEnter,
}: {
  label: string;
  placeholder?: string;
  text: string;
  onType: (text: string) => void;
  onEnter?: () => void;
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
          onEnter?.();
        }
      }}
    >
      <InputGroup className="h-10">
        <InputGroupAddon className="ps-3">
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label={label}
          placeholder={placeholder}
          maxLength={LONGEST_TEXT}
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => onType(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              onType("");
            }
          }}
          className="h-full [&::-webkit-search-cancel-button]:hidden"
        />
        {text === "" ? null : (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-sm"
              aria-label="Clear the search"
              onClick={(event) => {
                onType("");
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
