import type { ReactNode } from "react";

/** A link that leaves the site, which stays open behind it. */
export function OutsideLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-link transition-colors hover:text-link-hover"
    >
      {children}
    </a>
  );
}
