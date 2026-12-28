import { useEffect } from "react";
import { ACTIVE_NETWORK, networkUrl } from "@/lib/network";

const DEFAULT_DESCRIPTION =
  "Explore Stellar and Soroban on-chain: transactions, accounts, assets, smart contracts, and ledgers, on mainnet, testnet, and futurenet.";
const DEFAULT_PICTURE = "https://soroscan.io/og-image.png";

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

/** The path as the site itself writes it, for one that also works otherwise. */
function ownPath(pathname: string): string {
  const [place, ...rest] = pathname.replace(/^\/|\/+$/g, "").split("/");
  const own = place.toLowerCase();
  // the letters of an id stay as they are, but here stand names of pages
  const below =
    own === "contracts" ? rest.map((name) => name.toLowerCase()) : rest;
  return `/${[own, ...below].join("/")}`;
}

/**
 * Whether the server has filled in the head for this page. What it wrote about
 * another one, which the visitor has left, is given up here.
 */
function isFilledIn(url: string): boolean {
  const mark = document.head.querySelector<HTMLMetaElement>("meta[data-page]");
  if (mark?.content === url) {
    return true;
  }
  if (mark !== null) {
    mark.removeAttribute("data-page");
    document.head.querySelector('meta[name="robots"]')?.remove();
  }
  return false;
}

/**
 * Sets the document title, description, canonical link, and social tags for
 * the current route. For the page that was asked for the server has done it,
 * with facts that the app does not know at its start, and those stay.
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
    const url = networkUrl(
      {
        hostname: "soroscan.io",
        pathname: ownPath(window.location.pathname),
        search,
      },
      ACTIVE_NETWORK,
    );
    if (!isFilledIn(url)) {
      document.title = title;
      upsertMeta("name", "description", description);
      upsertMeta("property", "og:title", title);
      upsertMeta("property", "og:description", description);
      upsertMeta("property", "og:url", url);
      upsertMeta("property", "og:image", DEFAULT_PICTURE);
      upsertMeta("name", "twitter:title", title);
      upsertMeta("name", "twitter:description", description);
      upsertMeta("name", "twitter:image", DEFAULT_PICTURE);
      upsertCanonical(url);
    }

    if (noindex) {
      upsertMeta("name", "robots", "noindex");
      return () => {
        document.head.querySelector('meta[name="robots"]')?.remove();
      };
    }
  }, [title, description, search, noindex]);
}
