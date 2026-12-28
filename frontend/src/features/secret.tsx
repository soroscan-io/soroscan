import { SearchBox } from "@/components/search-box";
import { EntityShell } from "@/features/entity-shell";
import { secretText } from "@/lib/page-texts";
import { KEY, type Art } from "@/lib/pixel-drawings";
import { useSeo } from "@/lib/seo";

const ART: Art = { rows: KEY, className: "text-destructive" };

/** Where a page address that held a secret ends up, without the secret. */
export function SecretPage({ secret, of }: { secret: string; of: string }) {
  const title = `That was a ${secret}`;
  useSeo({ ...secretText(secret), noindex: true });
  return (
    <EntityShell
      title={title}
      art={ART}
      about={
        <p className="text-muted-foreground">
          Soroscan did not look it up, does not keep it, and took it out of the
          address bar.
        </p>
      }
    >
      <div className="flex max-w-2xl flex-col gap-5">
        <p className="text-pretty">
          Whoever has the {secret} of {of} can take everything in it. Nobody who
          wants to help you needs it.
        </p>
        <ul className="flex list-disc flex-col gap-2 ps-5 text-pretty">
          <li>
            Delete it from the history of your browser, which may still have it.
          </li>
          <li>
            If anybody else could have seen it, make a new wallet and move
            everything there now.
          </li>
          <li>To look up an account, use its address, which starts with G:</li>
        </ul>
        <SearchBox />
      </div>
    </EntityShell>
  );
}
