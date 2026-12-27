import { BookOpen, Braces, Bug, Globe } from "lucide-react";
import { GithubIcon } from "@/components/icons";
import { LogoMark } from "@/components/logo";
import { API_URL, REPO_URL } from "@/lib/links";

const LINKS = [
  { label: "API", href: API_URL, icon: Braces },
  {
    label: "GitHub",
    href: REPO_URL,
    icon: GithubIcon,
  },
  {
    label: "Report an issue",
    href: `${REPO_URL}/issues/new/choose`,
    icon: Bug,
  },
  {
    label: "Stellar docs",
    href: "https://developers.stellar.org",
    icon: BookOpen,
  },
  { label: "stellar.org", href: "https://stellar.org", icon: Globe },
];

export function SiteFooter() {
  return (
    <footer className="pt-6">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-10 sm:px-6 md:flex-row md:items-start md:justify-between lg:px-8">
        <div className="flex max-w-xs flex-col gap-3">
          <span className="flex items-center gap-2">
            <LogoMark size={18} />
            <span className="-translate-y-[1px] font-semibold tracking-tight">
              soroscan
            </span>
            <span className="text-xs text-muted-foreground">
              beta v{__APP_VERSION__}
            </span>
          </span>
          <p className="text-muted-foreground">
            See what's happening on Stellar. Open source under MIT, with data
            from public Horizon and Stellar RPC providers and an index of its
            own.
          </p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-16 gap-y-4">
          {LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="touchable inline-flex items-center gap-2 text-muted-foreground transition-colors hover:text-foreground"
            >
              <link.icon className="size-4" aria-hidden="true" />
              {link.label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
