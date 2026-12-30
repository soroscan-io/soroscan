import type { ReactNode } from "react";
import { AddressMarks } from "@/components/address";
import { AssetLogo } from "@/components/asset-icon";
import { PlaceIcon } from "@/components/place-icon";
import { ProjectPicture } from "@/components/project-picture";
import {
  CommandGroup,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { UntrustedText } from "@/components/untrusted-text";
import { WebsiteNotice } from "@/components/website";
import { truncateMiddle } from "@/lib/format";
import { kindOf, markOf, useLabels } from "@/lib/labels";
import { readPlace } from "@/lib/ledger-place";
import { NETWORKS } from "@/lib/network";
import { loadRecents } from "@/lib/recent-searches";
import { isExact, type Destination } from "@/lib/search";
import { explain, type Problem } from "@/lib/search-problem";
import type { Search } from "@/lib/use-search";

const PLACES: Record<Destination["type"], string> = {
  project: "Project",
  account: "Account",
  contract: "Contract",
  tx: "Transaction",
  ledger: "Ledger",
  asset: "Token",
};

const EXAMPLES: { place: Destination["type"]; hint: string }[] = [
  { place: "account", hint: "an address that starts with G" },
  { place: "contract", hint: "an address that starts with C" },
  { place: "tx", hint: "its hash" },
  { place: "ledger", hint: "its number" },
  { place: "asset", hint: "its name, such as USDC" },
];

function KnownAddress({ address }: { address: string }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5 font-mono">
      <AddressMarks address={address} mark={markOf(useLabels(), address)} />
      <span>{truncateMiddle(address)}</span>
    </span>
  );
}

function Token({ value }: { value: string }) {
  const [code, issuer] = value.split("-");
  if (issuer === undefined && code !== "XLM") {
    return (
      <span>
        All tokens named <UntrustedText value={code} maxLength={12} />
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
      <AssetLogo code={code} issuer={issuer} className="-translate-y-px" />
      <UntrustedText value={code} maxLength={12} />
      {issuer === undefined ? null : (
        <>
          <span className="text-muted-foreground">by</span>
          <KnownAddress address={issuer} />
        </>
      )}
    </span>
  );
}

function KnownProject({ id }: { id: string }) {
  const project = useLabels().projects?.get(id);
  return project === undefined ? null : (
    <span className="flex min-w-0 items-center gap-1.5">
      <ProjectPicture project={project} size={20} />
      <UntrustedText
        value={project.name}
        maxLength={60}
        className="font-medium"
      />
    </span>
  );
}

function Name({ type, value }: Destination) {
  switch (type) {
    case "project":
      return <KnownProject id={value} />;
    case "account":
    case "contract":
      return <KnownAddress address={value} />;
    case "asset":
      return <Token value={value} />;
    case "ledger":
      return (
        <span className="font-mono">
          {Number(value).toLocaleString("en-US")}
        </span>
      );
    case "tx":
      return (
        <span className="font-mono">
          {readPlace(value) ? value : truncateMiddle(value)}
        </span>
      );
  }
}

function Option({
  found,
  onChoose,
}: {
  found: Destination;
  onChoose: (found: Destination) => void;
}) {
  const { type, value, network } = found;
  const { known } = markOf(useLabels(), value);
  const kind = (known && kindOf(value, known)) ?? PLACES[type];
  return (
    <CommandItem
      value={`${type} ${value}`}
      onSelect={() => onChoose(found)}
      className="min-h-9 justify-between gap-4 px-3"
    >
      <Name {...found} />
      <CommandShortcut className="shrink-0 tracking-normal">
        {isExact(found) ? kind : null}
        {network === undefined ? null : ` on ${NETWORKS[network].label}`}
      </CommandShortcut>
    </CommandItem>
  );
}

function Problems({ problem }: { problem: Problem }) {
  const { title, text } = explain(problem);
  return (
    <div role="status" className="flex flex-col gap-1 px-4 py-3.5 text-left">
      <p className="font-medium">{title}</p>
      <p className="text-pretty text-muted-foreground">{text}</p>
    </div>
  );
}

/** For a visitor who does not know yet what can be looked up. */
function Examples() {
  return (
    <dl className="flex flex-col px-3 pt-1 pb-3">
      {EXAMPLES.map(({ place, hint }) => (
        <div key={place} className="flex items-center gap-3 py-1.5">
          <PlaceIcon place={place} className="size-4" />
          <dt className="w-24 shrink-0">{PLACES[place]}</dt>
          <dd className="text-muted-foreground">{hint}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Where the text in a search field can lead, or why it leads nowhere. Before
 * anything is typed, the places the visitor went to last.
 */
export function SearchList({
  search,
  hasExamples = false,
  className,
}: {
  search: Search;
  hasExamples?: boolean;
  className?: string;
}) {
  const { projects } = useLabels();
  const { text, options, problem, website, go } = search;
  const isEmpty = text.trim() === "" && problem === undefined;
  const recents = (isEmpty ? loadRecents() : []).filter(
    ({ type, value }) => type !== "project" || projects?.has(value),
  );
  const list = (places: Destination[]): ReactNode =>
    places.map((found) => (
      <Option
        key={`${found.type} ${found.value}`}
        found={found}
        onChoose={go}
      />
    ));
  if (isEmpty && recents.length === 0 && !hasExamples) {
    return null;
  }
  return (
    <div className={className}>
      {website === undefined ? null : (
        <div role="status" className="p-1">
          <WebsiteNotice website={website} className="rounded-md px-3" />
        </div>
      )}
      <CommandList className="max-h-[min(26rem,60svh)]">
        {options.length === 0 ? null : (
          <CommandGroup>{list(options)}</CommandGroup>
        )}
        {recents.length === 0 ? null : (
          <CommandGroup heading="Recent">{list(recents)}</CommandGroup>
        )}
      </CommandList>
      {problem === undefined ? null : <Problems problem={problem} />}
      {isEmpty && hasExamples ? <Examples /> : null}
    </div>
  );
}
