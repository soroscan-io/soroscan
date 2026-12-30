import type { ReactNode } from "react";
import { Link } from "react-router";
import { useHistoryFilter } from "@/features/contract/use-history-filter";

/** Opens what happened to a contract, or only what changed its code. */
export function HistoryLink({
  isCodeOnly = false,
  children,
}: {
  isCodeOnly?: boolean;
  children: ReactNode;
}) {
  const { hrefTo } = useHistoryFilter();
  return (
    <Link
      to={hrefTo(isCodeOnly)}
      replace
      onClick={() => window.scrollTo({ top: 0 })}
      className="touchable text-link transition-colors hover:text-link-hover"
    >
      {children}
    </Link>
  );
}
