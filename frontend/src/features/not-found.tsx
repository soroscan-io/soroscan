import { Link, useLocation } from "react-router";
import { SearchBox } from "@/components/search-box";
import { EntityShell } from "@/features/entity-shell";
import { GoTo } from "@/features/go-to";
import { appPath } from "@/lib/network";
import { UNKNOWN } from "@/lib/pixel-drawings";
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

function NotFound({ start, reason }: { start: string; reason?: Problem }) {
  useSeo({ title: "Page not found - Soroscan", noindex: true });
  const { title, text } = reason === undefined ? NO_PAGE : explain(reason);
  return (
    <EntityShell title={title} art={UNKNOWN}>
      <div className="flex max-w-2xl flex-col gap-5">
        <p className="text-pretty">{text}</p>
        <SearchBox start={start} />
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
  const text = decoded(useLocation().pathname);
  const target = classifySearch(text);
  const start = text.includes("/") ? "" : text;
  if (target.type !== "unknown") {
    return isExact(target) ? (
      <GoTo found={target} />
    ) : (
      <NotFound key={text} start={start} />
    );
  }
  const { problem } = target;
  return (
    <NotFound
      key={text}
      start={start}
      reason={problem.kind === "unknown" ? undefined : problem}
    />
  );
}
