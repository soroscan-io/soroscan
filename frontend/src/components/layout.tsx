import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Link,
  Navigate,
  NavLink,
  Outlet,
  useLocation,
  useNavigationType,
} from "react-router";
import { CheckIcon, MoonIcon, SearchIcon, SunIcon } from "lucide-react";
import { Tip } from "@/components/tip";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { AiChatWidget } from "@/components/ai/chat-widget";
import { ConnectionNotice } from "@/components/connection-notice";
import { LogoMark } from "@/components/logo";
import { Omnibox } from "@/components/omnibox";
import { SiteFooter } from "@/components/site-footer";
import { Assistant, type AskAi } from "@/lib/ai/assistant";
import { indexerAvailable } from "@/lib/indexer/client";
import { useHasProjects } from "@/lib/labels";
import { API_URL } from "@/lib/links";
import {
  ACTIVE_NETWORK,
  appPath,
  NETWORK_IDS,
  NETWORKS,
  networkUrl,
  type NetworkId,
} from "@/lib/network";
import { pageWithoutIt } from "@/lib/search-problem";
import { activeTheme, applyTheme, followDevice, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

function NetworkDot({ id }: { id: NetworkId }) {
  return (
    <span
      className={cn(
        "size-1.5 rounded-full",
        id === "mainnet" ? "bg-chart" : "bg-muted-foreground",
      )}
      aria-hidden="true"
    />
  );
}

function NetworkSwitcher() {
  const active = ACTIVE_NETWORK;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Switch network"
          className="flex h-8 items-center gap-1.5 rounded-md border border-transparent px-2.5 font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground"
        >
          <NetworkDot id={active} />
          {NETWORKS[active].label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-40 p-1">
        {NETWORK_IDS.map((id) => (
          <a
            key={id}
            href={networkUrl(window.location, id)}
            className={cn(
              "flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm transition-colors hover:bg-muted",
              id === active
                ? "font-medium text-foreground"
                : "text-muted-foreground",
            )}
          >
            <NetworkDot id={id} />
            {NETWORKS[id].label}
            {id === active ? (
              <CheckIcon className="ml-auto size-3.5" aria-hidden="true" />
            ) : null}
          </a>
        ))}
      </PopoverContent>
    </Popover>
  );
}

const RESETS: Partial<Record<NetworkId, string>> = {
  testnet: "All of it is wiped a few times a year.",
  futurenet: "All of it can be wiped at any time.",
};

/** Keeps anybody from taking test coins for money. */
function TestNetworkLine() {
  const resets = RESETS[ACTIVE_NETWORK];
  return resets === undefined ? null : (
    <p className="mx-auto w-full max-w-7xl px-4 pt-2 text-xs text-muted-foreground sm:px-6 lg:px-8">
      This is {NETWORKS[ACTIVE_NETWORK].label}, for trying things out. Coins
      here are worth nothing. {resets}
    </p>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => activeTheme());
  const next = theme === "dark" ? "light" : "dark";
  useEffect(() => followDevice(setTheme), []);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`Switch to the ${next} theme`}
          onClick={() => {
            applyTheme(next);
            setTheme(next);
          }}
          className="flex size-8 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-border hover:text-foreground"
        >
          {/* the icon names where the switch goes, not where you are */}
          {theme === "dark" ? (
            <SunIcon className="size-4" aria-hidden="true" />
          ) : (
            <MoonIcon className="size-4" aria-hidden="true" />
          )}
        </button>
      </TooltipTrigger>
      <Tip>Switch to the {next} theme</Tip>
    </Tooltip>
  );
}

const PAGE_LINK =
  "flex h-8 items-center rounded-md px-2.5 font-medium text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground";

function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.isContentEditable)
  );
}

/** Going back is left to the browser, which knows where somebody was. */
function useTopOfNewPage() {
  const { pathname } = useLocation();
  const isBack = useNavigationType() === "POP";
  const shown = useRef(pathname);

  useLayoutEffect(() => {
    if (shown.current === pathname) {
      return;
    }
    shown.current = pathname;
    if (!isBack) {
      window.scrollTo(0, 0);
    }
  }, [pathname, isBack]);
}

export function Layout() {
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  // the start page has the same search, only larger
  const isStart = location.pathname === "/";
  const elsewhere = pageWithoutIt(location);
  const hasProjects = useHasProjects();
  const [questions, offer] = useState<string[]>([]);
  const askAi = useRef<AskAi>(null);
  const assistant = useMemo(
    () => ({
      ask: (question: string) => askAi.current?.(question),
      offer,
    }),
    [],
  );
  useTopOfNewPage();

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const isShortcut =
        (event.key === "k" && (event.metaKey || event.ctrlKey)) ||
        (event.key === "/" && !isTypingTarget(event.target));
      if (isShortcut) {
        event.preventDefault();
        setSearchOpen(true);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex min-h-svh flex-col">
      {/* opaque, not translucent: rows scrolling underneath a sticky bar
          read as a rendering fault rather than as depth */}
      <header className="sticky top-0 z-40 bg-background">
        <div className="mx-auto flex h-14 w-full max-w-7xl items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
          <div className="me-auto flex items-center gap-5">
            <Link to={appPath("/")} className="flex items-center gap-2.5">
              <LogoMark size={26} />
              <span className="-translate-y-[1.5px] text-xl font-semibold tracking-tight max-[359px]:sr-only">
                soroscan
              </span>
            </Link>
            {indexerAvailable(ACTIVE_NETWORK) ? (
              // a phone has no room for it, so the start page leads there
              <nav aria-label="Pages" className="flex max-sm:hidden">
                <NavLink to={appPath("/contracts")} className={PAGE_LINK}>
                  Contracts
                </NavLink>
                {hasProjects ? (
                  <NavLink to={appPath("/projects")} className={PAGE_LINK}>
                    Projects
                  </NavLink>
                ) : null}
                <a href={API_URL} className={PAGE_LINK}>
                  API
                </a>
              </nav>
            ) : null}
          </div>
          <Button
            variant="outline"
            onClick={() => setSearchOpen(true)}
            className={cn(
              "w-full max-w-xs shrink justify-between border-0 bg-muted/60 text-muted-foreground shadow-none hover:bg-muted sm:flex",
              isStart && "hidden sm:hidden",
            )}
          >
            <span className="flex items-center gap-2">
              <SearchIcon className="size-4" aria-hidden="true" />
              <span className="max-[389px]:sr-only">Search</span>
            </span>
            <kbd className="hidden rounded bg-muted px-1.5 font-mono text-xs sm:block">
              /
            </kbd>
          </Button>
          <NetworkSwitcher />
          <ThemeToggle />
        </div>
      </header>
      <Omnibox open={searchOpen} onOpenChange={setSearchOpen} />
      <TestNetworkLine />
      <div className="flex-1">
        {elsewhere === undefined ? (
          <Assistant value={assistant}>
            <Outlet />
          </Assistant>
        ) : (
          <Navigate to={appPath(elsewhere)} replace />
        )}
      </div>
      <SiteFooter />
      <ConnectionNotice />
      <AiChatWidget ref={askAi} offered={questions} />
    </div>
  );
}
