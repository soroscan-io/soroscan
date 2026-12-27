import { SearchBox } from "@/components/search-box";
import { UntrustedText } from "@/components/untrusted-text";
import { WebsiteNotice } from "@/components/website";
import { EntityShell } from "@/features/entity-shell";
import { GoTo } from "@/features/go-to";
import { useLabels } from "@/lib/labels";
import { UNKNOWN } from "@/lib/pixel-drawings";
import { reportedWebsiteIn } from "@/lib/reported-websites";
import { classifySearch, isExact, type Place } from "@/lib/search";
import { explain, problemOf } from "@/lib/search-problem";
import { useSeo } from "@/lib/seo";

const EXPECTED: Record<Place, { name: string; shape: string }> = {
  account: {
    name: "account address",
    shape: "The address of an account starts with G and has 56 characters.",
  },
  contract: {
    name: "contract address",
    shape: "The address of a contract starts with C and has 56 characters.",
  },
  tx: {
    name: "transaction hash",
    shape:
      "The hash of a transaction has 64 characters: digits and the letters a to f.",
  },
  ledger: {
    name: "ledger number",
    shape: "Ledgers are counted from 1, and the newest has the highest number.",
  },
  asset: {
    name: "token",
    shape:
      "A token is found by its name, such as USDC. Its name can have up to 12 letters and digits.",
  },
};

function Invalid({ expected, value }: { expected: Place; value: string }) {
  const { name, shape } = EXPECTED[expected];
  const title = `Not a valid ${name}`;
  const website = reportedWebsiteIn(useLabels(), value);
  const problem = problemOf(value);
  const { title: reason, text } =
    problem.kind === "unknown" || website !== undefined
      ? { title, text: shape }
      : explain(problem);
  useSeo({ title: `${title} - Soroscan`, noindex: true });
  return (
    <EntityShell
      title={reason}
      art={UNKNOWN}
      identifier={
        <UntrustedText
          value={value}
          maxLength={120}
          className="font-mono break-all text-muted-foreground"
        />
      }
      notice={website && <WebsiteNotice website={website} />}
    >
      <div className="flex max-w-2xl flex-col gap-5">
        <p className="text-pretty">{text}</p>
        <SearchBox start={value} />
      </div>
    </EntityShell>
  );
}

/**
 * For an address of a page that names nothing of the kind it should. What it
 * names completely is opened where it belongs, and everything else gets the
 * reason and a second try.
 */
export function InvalidEntity(props: { expected: Place; value: string }) {
  const target = classifySearch(props.value);
  return target.type !== "unknown" && isExact(target) ? (
    <GoTo found={target} />
  ) : (
    <Invalid {...props} />
  );
}
