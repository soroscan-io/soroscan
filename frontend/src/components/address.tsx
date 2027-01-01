import { use, type ClipboardEvent } from "react";
import { TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import { CopyButton } from "@/components/copy-button";
import { Identicon } from "@/components/identicon";
import { PlaceIcon } from "@/components/place-icon";
import { Tip } from "@/components/tip";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { UntrustedText } from "@/components/untrusted-text";
import { highlightAddress } from "@/lib/address-highlight";
import { Brief } from "@/lib/brief";
import { sanitizeChainText, truncateMiddle } from "@/lib/format";
import { kindOf, useMark, warningOf, type Mark } from "@/lib/labels";
import { appPath } from "@/lib/network";
import { readId, searchTargetPath } from "@/lib/search";
import { cn } from "@/lib/utils";

interface AddressProps {
  value: string;
  className?: string;
  /** all of it, or only where the panel is wide enough for that */
  full?: boolean | "wide";
  /** the icon of its kind instead of its face, where a large face is near */
  byKind?: boolean;
  /** without its face, where that stands right before it already */
  isBare?: boolean;
  /**
   * its name in place of the address, for a mere pointer to a known one. It
   * is cut short to fit on one line, unless it has to be whole
   */
  byName?: boolean | "whole";
}

/** The whole address, and everything known about who is behind it. */
function Details({ address, mark }: { address: string; mark: Mark }) {
  const { known, report } = mark;
  const warning = warningOf(mark);
  return (
    <span className="flex flex-col gap-1">
      {known === undefined ? null : (
        <span>
          <UntrustedText
            value={known.name}
            maxLength={60}
            className="font-medium"
          />{" "}
          {kindOf(address, known)}
        </span>
      )}
      {warning === undefined ? null : (
        <span>
          {warning}:{" "}
          {report === undefined ? (
            "its own project warns about it."
          ) : (
            <UntrustedText value={report.note} maxLength={200} />
          )}
        </span>
      )}
      <span className="break-all font-mono">{address}</span>
    </span>
  );
}

/**
 * What stands before an address: the warning, its face, and its name. The
 * warning goes first and the name right before the address, so that in a
 * sentence about two addresses it is clear whose it is.
 */
export function AddressMarks({
  address,
  mark,
  bare = false,
  hasName = true,
}: {
  address: string;
  mark: Mark;
  bare?: boolean;
  hasName?: boolean;
}) {
  const name = hasName ? mark.known?.name : undefined;
  const warning = warningOf(mark);
  return (
    <>
      {/* the square glyphs sit optically centered on the letters rather
          than on the baseline, where their bottom edge would leave them
          riding above the text */}
      {warning === undefined ? null : (
        <>
          <TriangleAlert
            className="size-3.5 shrink-0 self-center text-destructive"
            aria-hidden="true"
          />
          {/* the sign warns alone in a place too narrow for the word and the
              address, and before a name, which says it too where its own
              project warns about it */}
          <span
            className={cn(
              "-ms-0.5 font-sans font-medium text-destructive",
              warning === "Reported" ? "@max-[13.5rem]:sr-only" : "sr-only",
            )}
          >
            {warning}
          </span>
        </>
      )}
      {bare ? null : <Identicon address={address} className="self-center" />}
      {name === undefined ? null : (
        <UntrustedText
          value={name}
          maxLength={60}
          className="min-w-0 truncate font-sans font-medium text-foreground"
        />
      )}
    </>
  );
}

/**
 * Middle-truncated address or hash in monospace. The full value stays
 * available to screen readers, to the copy button, and to manual
 * selection (copying the truncated text yields the full value).
 * Accounts get their SEP-33 identicon so the same entity is
 * recognizable across rows and across the ecosystem. Hovering reveals
 * the untruncated value and marks every other place the same entity
 * appears on the page.
 */
export function Address({
  value,
  className,
  full = false,
  byKind = false,
  isBare = false,
  byName = false,
}: AddressProps) {
  const isBrief = use(Brief);
  const clean = sanitizeChainText(value);
  const showIdenticon =
    !byKind && !isBare && /^[GCM]/.test(clean) && clean.length >= 56;
  const mark = useMark(clean);
  const warning = warningOf(mark);
  const name = byName ? mark.known?.name : undefined;
  const known = [warning, mark.known?.name]
    .filter((part) => part !== undefined)
    .join(" ");

  function copyFullValue(event: ClipboardEvent) {
    event.preventDefault();
    event.clipboardData.setData("text/plain", clean);
  }

  const target = readId(clean);
  const isTransaction = target?.type === "tx" && byKind;
  // one in full is what its own page is about
  const hasPage =
    target?.type === "account" ||
    target?.type === "contract" ||
    (isTransaction && full === false);
  const destination = hasPage ? appPath(searchTargetPath(target)) : undefined;
  const label = name ? (
    <UntrustedText value={name} maxLength={60} className="font-sans" />
  ) : (
    <bdi aria-hidden="true" className={full === true ? "break-all" : undefined}>
      {full === "wide" ? (
        <>
          <span className="@max-[50rem]:hidden">{clean}</span>
          <span className="@min-[50rem]:hidden">{truncateMiddle(clean)}</span>
        </>
      ) : full ? (
        clean
      ) : (
        truncateMiddle(clean)
      )}
    </bdi>
  );

  const body = (
    <span
      data-address={clean}
      data-known={known || undefined}
      data-boxed={warning || (known && !name) ? "" : undefined}
      data-warned={warning && ""}
      onMouseEnter={() => highlightAddress(clean)}
      onMouseLeave={() => highlightAddress(null)}
      // baseline, not center: an inline-flex box with no baseline-aligned
      // item takes its baseline from the box bottom, which lifts the
      // address off the baseline of the text it sits in. And no wider than
      // the address in a column either: the mark on hover fills this box
      className={cn(
        "inline-flex w-fit max-w-full min-w-0 items-baseline gap-1.5 font-mono",
        // the mark reaches a little further, which must not break the name
        byName === "whole" && "max-w-none",
        className,
      )}
    >
      {byKind && target !== undefined ? (
        <PlaceIcon place={target.type} className="size-3.5 self-center" />
      ) : null}
      <AddressMarks
        address={clean}
        mark={mark}
        bare={!showIdenticon}
        hasName={name === undefined}
      />
      {/* where there is too little room, both go to the next line, but a name
          alone stays on its own and is cut short */}
      <span
        className={cn("inline-flex items-baseline gap-1.5", name && "min-w-0")}
      >
        <span onCopy={copyFullValue} className={name && "min-w-0"}>
          {/* an entity with a page of its own reads as a link and is
              coloured like one */}
          {destination ? (
            <Link
              to={destination}
              aria-label={name ? undefined : clean}
              className={cn(
                "text-link transition-colors hover:text-link-hover",
                name && "block",
                name && (byName === "whole" ? "wrap-anywhere" : "truncate"),
              )}
            >
              {label}
            </Link>
          ) : (
            <span aria-label={clean}>{label}</span>
          )}
        </span>
        {name || isBrief ? null : (
          <CopyButton
            value={clean}
            label="Copy full value"
            className="self-center"
          />
        )}
      </span>
    </span>
  );

  // an untruncated address is already all there, so it needs no tooltip
  if (full === true) {
    return body;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{body}</TooltipTrigger>
      {/* clear of the trigger: a tooltip touching the address would take
          the pointer off it and drop the highlight the moment it opens */}
      <Tip sideOffset={6} className="max-w-[min(32rem,calc(100vw-2rem))]">
        <Details address={clean} mark={mark} />
      </Tip>
    </Tooltip>
  );
}
