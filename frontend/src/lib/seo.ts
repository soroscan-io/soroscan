import { useEffect } from "react";
import { ACTIVE_NETWORK, networkUrl } from "@/lib/network";

const DEFAULT_DESCRIPTION =
  "Explore Stellar and Soroban on-chain: transactions, accounts, assets, smart contracts, and ledgers, on mainnet, testnet, and futurenet.";

function upsertMeta(attr: "name" | "property", key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(
    `meta[${attr}="${key}"]`,
  );
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertCanonical(href: string) {
  let el = document.head.querySelector<HTMLLinkElement>(
    'link[rel="canonical"]',
  );
  if (!el) {
    el = document.createElement("link");
    el.rel = "canonical";
    document.head.appendChild(el);
  }
  el.href = href;
}

/**
 * Sets the document title, description, canonical link, and social tags for
 * the current route. The app serves one static <head>, so each page keeps its
 * own metadata here for crawlers and link unfurlers that run javascript.
 */
export function useSeo(opts: {
  title: string;
  description?: string;
  /** what tells one page from another behind its path, as in "?tab=new" */
  search?: string;
  noindex?: boolean;
}) {
  const {
    title,
    description = DEFAULT_DESCRIPTION,
    search = "",
    noindex = false,
  } = opts;
  useEffect(() => {
    document.title = title;
    upsertMeta("name", "description", description);
    upsertMeta("property", "og:title", title);
    upsertMeta("property", "og:description", description);
    upsertMeta("name", "twitter:title", title);
    upsertMeta("name", "twitter:description", description);

    const url = networkUrl(
      {
        hostname: "soroscan.io",
        pathname: window.location.pathname,
        search,
      },
      ACTIVE_NETWORK,
    );
    upsertMeta("property", "og:url", url);
    upsertCanonical(url);

    if (noindex) {
      upsertMeta("name", "robots", "noindex");
      return () => {
        document.head.querySelector('meta[name="robots"]')?.remove();
      };
    }
  }, [title, description, search, noindex]);
}
