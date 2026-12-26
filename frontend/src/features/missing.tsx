import type { ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import { Explanation } from "@/components/explanation";
import { existsQuery } from "@/lib/existence";
import {
  ACTIVE_NETWORK,
  NETWORK_IDS,
  NETWORKS,
  networkUrl,
  type NetworkId,
} from "@/lib/network";
import { searchTargetPath, type Found, type Place } from "@/lib/search";

const OTHERS = NETWORK_IDS.filter((id) => id !== ACTIVE_NETWORK);

const THINGS: Record<Place, string> = {
  account: "account",
  contract: "contract",
  tx: "transaction",
  ledger: "ledger",
  asset: "token",
};

function namesOf(networks: NetworkId[], word: "and" | "or"): string {
  return networks.map((id) => NETWORKS[id].label).join(` ${word} `);
}

function OpenThere({ found, on }: { found: Found; on: NetworkId }) {
  const { hostname } = window.location;
  return (
    <a
      href={networkUrl(
        { hostname, pathname: searchTargetPath(found), search: "" },
        on,
      )}
      className="text-link transition-colors hover:text-link-hover"
    >
      Open it on {NETWORKS[on].label}
    </a>
  );
}

/**
 * Stands where something should be that this network does not have. The other
 * networks are asked too, because a link easily loses its network on the way.
 */
export function Missing({
  found,
  title,
  next,
  children,
}: {
  found: Found;
  title: string;
  next?: ReactNode;
  children: ReactNode;
}) {
  const answers = useQueries({
    queries: OTHERS.map((network) => existsQuery(network, found)),
  });
  const answered = (isThere: boolean) =>
    OTHERS.filter((_, index) => answers[index].data === isThere);
  const [there, elsewhere] = [answered(true), answered(false)];
  if (there.length > 0) {
    return (
      <Explanation
        title={`It is on ${namesOf(there, "and")}`}
        next={
          <p className="flex flex-wrap gap-x-6 gap-y-1">
            {there.map((network) => (
              <OpenThere key={network} found={found} on={network} />
            ))}
          </p>
        }
      >
        <p>
          You are looking at {NETWORKS[ACTIVE_NETWORK].label}, which has no such{" "}
          {THINGS[found.type]}.
        </p>
      </Explanation>
    );
  }
  const isLooking = answers.some(({ isPending }) => isPending);
  return (
    <Explanation title={title} next={next}>
      {children}
      {isLooking ? (
        <p>Looking on {namesOf(OTHERS, "and")} too.</p>
      ) : elsewhere.length > 0 ? (
        <p>It is not on {namesOf(elsewhere, "or")} either.</p>
      ) : null}
    </Explanation>
  );
}
