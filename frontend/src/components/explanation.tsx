import type { ReactNode } from "react";
import { UpstreamError } from "@/lib/failover";
import { tryAgain } from "@/lib/missing-code";
import { cn } from "@/lib/utils";

/**
 * Stands where a page has nothing to show: what happened, what that means,
 * and what to do next.
 */
export function Explanation({
  title,
  next,
  className,
  children,
}: {
  title: string;
  next?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn("flex max-w-2xl flex-col items-start gap-3", className)}
    >
      <div role="status" className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">{title}</h2>
        <div className="flex flex-col gap-2 text-pretty text-muted-foreground">
          {children}
        </div>
      </div>
      {next}
    </section>
  );
}

/** What is needed of a query to say that it failed and to ask again. */
interface FailedQuery {
  error: Error | null;
  isFetching?: boolean;
  refetch: () => unknown;
}

function TryAgain({ query }: { query: FailedQuery }) {
  return (
    <button
      type="button"
      // a button that is really switched off would lose the focus
      aria-disabled={query.isFetching}
      onClick={() => {
        if (!query.isFetching) {
          void tryAgain(query);
        }
      }}
      className="touchable text-link transition-colors hover:text-link-hover aria-disabled:text-muted-foreground"
    >
      {query.isFetching ? "Trying again" : "Try again now"}
    </button>
  );
}

const REFUSED = 429;

const PUBLIC_SERVERS = {
  failed:
    "Soroscan reads Stellar through public servers, and none of them gave a usable answer just now.",
  refused:
    "Soroscan reads Stellar through public servers, and they refuse more requests from your connection for a moment.",
};
const OWN_COUNT = {
  failed:
    "Soroscan counts this itself, and its server gave no usable answer just now.",
  refused:
    "Soroscan counts this itself, and its server refuses more requests from your connection for a moment.",
};

/** For a page that could not be loaded, which says nothing about its subject. */
export function NotLoaded({
  what,
  about = what,
  isOwnCount = false,
  query,
}: {
  /** for example "this account" */
  what: string;
  /** what nobody should think is broken now, when that is something else */
  about?: string;
  /** it comes from the index of this site, and no public server was asked */
  isOwnCount?: boolean;
  query: FailedQuery;
}) {
  const isRefused =
    query.error instanceof UpstreamError && query.error.status === REFUSED;
  const reasons = isOwnCount ? OWN_COUNT : PUBLIC_SERVERS;
  return (
    <Explanation
      title={`Could not load ${what}`}
      next={<TryAgain query={query} />}
    >
      <p>
        {isRefused ? reasons.refused : reasons.failed} That says nothing about{" "}
        {about}. This page keeps trying by itself.
      </p>
    </Explanation>
  );
}

/** The same in one line, for a part of a page. */
export function PartNotLoaded({
  what,
  query,
}: {
  what: string;
  query: FailedQuery;
}) {
  return (
    <p className="text-muted-foreground">
      <span role="status">Could not load {what}.</span>{" "}
      <TryAgain query={query} />
    </p>
  );
}
