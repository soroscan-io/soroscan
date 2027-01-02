import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Questions } from "@/components/ai/questions";
import { Backdrop } from "@/components/backdrop";
import type { Icon } from "@/components/icons";
import { InfoHint } from "@/components/info-hint";
import { PixelArt, PixelTile } from "@/components/pixel-art";
import { StatRow } from "@/components/stat";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  TAB_PARAM,
  TAB_PILL,
  usePressed,
  useTabParam,
} from "@/features/entity-tabs";
import type { Art } from "@/lib/pixel-drawings";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";

export interface EntityTab {
  value: string;
  label: ReactNode;
  /** left out where all tabs show the same, each for something else */
  content?: ReactNode;
}

interface HeroProps {
  title: ReactNode;
  /** what stands beside the title */
  action?: ReactNode;
  /** what it is and whose, below the title */
  about?: ReactNode;
  /** what it goes by exactly, to compare and to copy */
  identifier?: ReactNode;
  /** what the page is about, in squares */
  art?: Art;
  /** stands in place of the squares, which it gets along with its size */
  picture?: (size: number, squares: ReactNode) => ReactNode;
  /** many small pictures, in place of the large one behind the title */
  wall?: ReactNode;
  /** draws a red line around the picture; the notice says why */
  hasWarning?: boolean;
  /** a warning that goes before everything else */
  notice?: ReactNode;
  /** what to ask about it; an empty list keeps the room while that is unknown */
  questions?: string[];
}

const BACKDROP_SIZE = 256;

/** What the page is about. */
function Hero({
  title,
  action,
  about,
  identifier,
  art,
  picture,
  wall,
  hasWarning,
  notice,
  questions,
  stats,
  children,
}: HeroProps & {
  /** the numbers to know first */
  stats?: ReactNode;
  children?: ReactNode;
}) {
  const isWide = useMediaQuery("print, (min-width: 40rem)");
  const tile = art && <PixelTile art={art} hasWarning={hasWarning} />;
  const shown = picture ? picture(isWide ? 80 : 56, tile) : tile;
  const large = art && (
    <PixelArt
      rows={art.rows}
      className={cn("size-64 max-sm:size-48", art.className)}
      style={{ color: art.color }}
    />
  );
  return (
    <section data-slot="panel" className="flex flex-col gap-5">
      <div className="relative isolate flex flex-col gap-5">
        <Backdrop isFine={wall !== undefined}>
          {wall ?? (picture ? picture(BACKDROP_SIZE, large) : large)}
        </Backdrop>
        <div
          className={cn(
            "grid items-center gap-x-4 gap-y-3 sm:gap-x-5",
            shown && "grid-cols-[auto_minmax(0,1fr)]",
          )}
        >
          {shown ? <div className="sm:self-start">{shown}</div> : null}
          {/* on a phone the picture stands beside the title only, which leaves
            an address the whole width */}
          <div className="contents min-w-0 flex-col gap-1.5 sm:flex">
            <div className="flex min-w-0 items-center gap-4 max-sm:justify-between">
              <h1 className="min-w-0 text-3xl font-medium tracking-tight wrap-break-word">
                {title}
              </h1>
              {action}
            </div>
            <div
              className={cn(
                "flex min-w-0 flex-col gap-1.5",
                shown && "max-sm:col-span-2",
              )}
            >
              {about}
              {identifier}
            </div>
          </div>
        </div>
        {notice}
        {questions === undefined ? null : <Questions questions={questions} />}
        {children}
      </div>
      {stats === undefined ? null : <StatRow>{stats}</StatRow>}
    </section>
  );
}

/** Short facts side by side below a title, and no line at all without any. */
export function Facts({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground empty:hidden">
      {children}
    </div>
  );
}

const STACK = "flex flex-col gap-8";

function TabbedPage({
  tabs,
  tabsAreSteps,
  children,
  ...hero
}: HeroProps & {
  tabs: EntityTab[];
  tabsAreSteps?: boolean;
  /** what all tabs show, when none has content of its own */
  children?: ReactNode;
}) {
  const [open, setOpen] = useTabParam(
    tabs.map(({ value }) => value),
    tabsAreSteps,
  );
  const pressed = usePressed();
  const isShared = tabs.every(({ content }) => content === undefined);
  return (
    <Tabs
      value={open}
      onValueChange={setOpen}
      // otherwise a click opens a tab twice, with the button and the focus, and
      // the arrow keys every tab they pass
      activationMode={tabsAreSteps ? "manual" : "automatic"}
      className={STACK}
    >
      <Hero {...hero}>
        <TabsList
          {...pressed}
          className="flex h-auto w-full flex-wrap justify-start gap-x-0.5 gap-y-1 rounded-none bg-transparent p-0"
        >
          {tabs.map(({ value, label }) => (
            <TabsTrigger key={value} value={value} className={TAB_PILL}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Hero>
      {isShared ? (
        // stays in place when another tab opens
        <TabsContent value={open} tabIndex={-1} className={STACK}>
          {children}
        </TabsContent>
      ) : (
        tabs.map(({ value, content }) => (
          // what is in it can be reached, so it needs no stop of its own
          <TabsContent
            key={value}
            value={value}
            tabIndex={-1}
            className={STACK}
          >
            {content}
          </TabsContent>
        ))
      )}
    </Tabs>
  );
}

/** The frame of every page about one thing: what it is, then the details. */
export function EntityShell({
  tabs,
  tabsAreSteps,
  stats,
  children,
  ...hero
}: HeroProps & {
  tabs?: EntityTab[];
  /** whether back returns to the tab before */
  tabsAreSteps?: boolean;
  /** the numbers to know first, on a page without tabs */
  stats?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      {tabs === undefined ? (
        <div className={STACK}>
          <Hero {...hero} stats={stats} />
          {children}
        </div>
      ) : (
        <TabbedPage tabs={tabs} tabsAreSteps={tabsAreSteps} {...hero}>
          {children}
        </TabbedPage>
      )}
    </main>
  );
}

/** Opens another tab of the same page, from its beginning. */
export function TabLink({
  tab,
  children,
}: {
  tab: string;
  children: ReactNode;
}) {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set(TAB_PARAM, tab);
  return (
    <Link
      to={`?${next.toString()}`}
      replace
      onClick={() => window.scrollTo({ top: 0 })}
      className="touchable text-link transition-colors hover:text-link-hover"
    >
      {children}
    </Link>
  );
}

/** One fact in a list of them, side by side where there is room for it. */
export function Row({
  icon: Picture,
  label,
  hint,
  children,
}: {
  /** the same for the same sort of fact; none where somebody else wrote the label */
  icon?: Icon;
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-y-0.5 py-2 @xl:grid-cols-[13rem_minmax(0,1fr)] @xl:gap-x-8">
      <dt className="flex items-center gap-1.5 self-start text-muted-foreground">
        {Picture === undefined ? null : (
          <Picture className="me-0.5 size-4 shrink-0" aria-hidden="true" />
        )}
        {label}
        {hint === undefined ? null : <InfoHint>{hint}</InfoHint>}
      </dt>
      <dd
        className={cn(
          "min-w-0",
          // in line with the label above it and not with the icon
          Picture && "ps-6 @xl:ps-0",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

/**
 * Stands in for one Row value while it loads. It sits inside a line box of
 * the row's own height, so a page of placeholders is exactly as tall as the
 * page of text that replaces it and nothing shifts on arrival.
 */
export function ValueBar({ className }: { className?: string }) {
  return (
    <span className="flex h-[1lh] items-center">
      <Skeleton className={cn("h-5", className)} />
    </span>
  );
}

/** Stands in for the words of a title or a label; as wide as its padding. */
export function TitleBar({ className }: { className: string }) {
  return (
    <span className={cn("relative", className)}>
      {"\u00a0"}
      <Skeleton className="absolute inset-0" />
    </span>
  );
}
