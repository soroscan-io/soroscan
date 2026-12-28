import { Link, useLocation } from "react-router";
import { SearchBox } from "@/components/search-box";
import { WebsiteNotice } from "@/components/website";
import { EntityShell } from "@/features/entity-shell";
import { GoTo } from "@/features/go-to";
import { useLabels } from "@/lib/labels";
import { appPath } from "@/lib/network";
import { NOT_FOUND_TEXT } from "@/lib/page-texts";
import { UNKNOWN } from "@/lib/pixel-drawings";
import { reportedWebsiteIn } from "@/lib/reported-websites";
import { classifySearch, isExact } from "@/lib/search";
import { explain, type Problem } from "@/lib/search-problem";
import { useSeo } from "@/lib/seo";

function decoded(pathname: string): string {
  try {
    return decodeURIComponent(pathname).slice(1);
  } catch {
    return ""; // a broken escape such as %zz
  }
}

const NO_PAGE = {
  title: "Page not found",
  text: "If you typed the address, check it for a mistake. If you pasted it, check that all of it was copied. Or look for it here:",
};

function NotFound({ path, reason }: { path: string; reason?: Problem }) {
  useSeo({ ...NOT_FOUND_TEXT, noindex: true });
  const website = reportedWebsiteIn(useLabels(), path);
  const { title, text } =
    reason === undefined || website !== undefined ? NO_PAGE : explain(reason);
  return (
    <EntityShell
      title={title}
      art={UNKNOWN}
      notice={website && <WebsiteNotice website={website} />}
    >
      <div className="flex max-w-2xl flex-col gap-5">
        <p className="text-pretty">{text}</p>
        <SearchBox start={path.includes("/") ? "" : path} />
        <Link
          to={appPath("/")}
          className="text-link transition-colors hover:text-link-hover"
        >
          Go to the start page
        </Link>
      </div>
    </EntityShell>
  );
}

/** For a path without a page, unless it still says what is meant. */
export function NotFoundPage() {
  const path = decoded(useLocation().pathname);
  const target = classifySearch(path);
  if (target.type !== "unknown") {
    return isExact(target) ? (
      <GoTo found={target} />
    ) : (
      <NotFound key={path} path={path} />
    );
  }
  const { problem } = target;
  return (
    <NotFound
      key={path}
      path={path}
      reason={problem.kind === "unknown" ? undefined : problem}
    />
  );
}
