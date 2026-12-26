import { PixelTile } from "@/components/pixel-art";
import { ATTENTION } from "@/lib/pixel-drawings";
import { REPO_URL } from "@/lib/links";

const LINK = "text-link transition-colors hover:text-link-hover";

/** For when the page itself is broken. It stands on nothing that could be. */
export function Crash() {
  return (
    <main
      role="alert"
      className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8 lg:px-8"
    >
      <div className="flex items-center gap-4 sm:gap-5">
        <PixelTile
          art={{
            rows: ATTENTION,
            className: "text-amber-800 dark:text-amber-400",
          }}
        />
        <h1 className="text-3xl font-medium tracking-tight">This page broke</h1>
      </div>
      <p className="max-w-2xl text-pretty">
        That is a mistake in Soroscan. It says nothing about what you were
        looking for, and nothing of yours was touched: this site can only read.
      </p>
      <p className="flex flex-wrap gap-x-6 gap-y-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className={LINK}
        >
          Load it again
        </button>
        <a href="/" className={LINK}>
          Go to the start page
        </a>
        <a
          href={`${REPO_URL}/issues/new/choose`}
          target="_blank"
          rel="noreferrer"
          className={LINK}
        >
          Report it
        </a>
      </p>
    </main>
  );
}
