import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "react-router";
import { Explanation, NotLoaded } from "@/components/explanation";
import type { Labels } from "@/lib/labels";
import {
  ACTIVE_NETWORK,
  appPath,
  DEFAULT_NETWORK,
  NETWORKS,
  networkUrl,
} from "@/lib/network";

const LINK = "text-link transition-colors hover:text-link-hover";

/** Why there is no list of projects, and where to go instead. */
export function NoProjects({ labels }: { labels: UseQueryResult<Labels> }) {
  const { label, labelUrls } = NETWORKS[ACTIVE_NETWORK];
  if (labelUrls.length === 0) {
    const covered = NETWORKS[DEFAULT_NETWORK].label;
    return (
      <Explanation
        title={`The list of projects covers ${covered} only`}
        next={
          <a
            href={networkUrl(window.location, DEFAULT_NETWORK)}
            className={LINK}
          >
            Open this page on {covered}
          </a>
        }
      >
        <p>
          On {label} you can look up a contract, a token or an account by its
          address.
        </p>
      </Explanation>
    );
  }
  if (labels.isError) {
    return <NotLoaded what="the projects" source="list" query={labels} />;
  }
  return (
    <Explanation
      title="The list of projects is not there yet"
      next={
        <Link to={appPath("/contracts")} className={LINK}>
          See which contracts are used the most
        </Link>
      }
    >
      <p>
        Soroscan is putting it together, with a proof for every address in it.
      </p>
    </Explanation>
  );
}
