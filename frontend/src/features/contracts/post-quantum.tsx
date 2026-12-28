import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { SignatureList } from "@/features/post-quantum/lists";
import { ValueBar } from "@/features/entity-shell";
import { count } from "@/lib/flow/text";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { latestOfEach } from "@/lib/post-quantum";
import { postQuantumQuery } from "@/lib/queries";

const TITLE = "Post-quantum signatures";
const FEW = 3; // so that the most used ones stay near

/** The smart accounts that signed last with a post-quantum signature. */
export function PostQuantum() {
  const query = useQuery(postQuantumQuery(ACTIVE_NETWORK));
  if (query.isError) {
    return (
      <Panel title={TITLE}>
        <PartNotLoaded what="the post-quantum signatures" query={query} />
      </Panel>
    );
  }
  const latest = query.data && latestOfEach(query.data.signatures);
  if (latest?.length === 0) {
    return null;
  }
  return (
    <SignatureList
      title={TITLE}
      hint="Nobody has broken Ed25519, the usual kind, but a large enough quantum computer could forge it in theory. Since protocol 30 smart accounts can also sign with ML-DSA, which is designed to resist that. The accounts that did so last come first, whatever the period above."
      about={
        latest === undefined ? (
          <ValueBar className="w-full max-w-[28rem]" />
        ) : (
          <>
            {count(query.data?.totals.accounts ?? 0, "smart account")} already
            signed with ML-DSA, designed to resist quantum computers.
          </>
        )
      }
      action={
        <Link
          to={appPath("/contracts/post-quantum")}
          className="touchable text-link transition-colors hover:text-link-hover"
        >
          See all
          <span className="sr-only"> post-quantum signatures</span>
        </Link>
      }
      rows={latest?.slice(0, FEW)}
      atFirst={FEW}
    />
  );
}
