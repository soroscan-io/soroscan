import { useQuery } from "@tanstack/react-query";
import { ListFilter } from "lucide-react";
import { Explanation, NotLoaded } from "@/components/explanation";
import { Box, Menu } from "@/components/menu";
import { Notice } from "@/components/notice";
import { SearchField } from "@/components/search-field";
import { Stat, StatRow, StatSkeleton } from "@/components/stat";
import { EntityShell } from "@/features/entity-shell";
import { useTabParam } from "@/features/entity-tabs";
import {
  AccountList,
  ContractList,
  SignatureList,
} from "@/features/post-quantum/lists";
import { useChoices } from "@/features/post-quantum/use-choices";
import { count } from "@/lib/flow/text";
import { formatAgo, formatTimestamp } from "@/lib/format";
import { indexerAvailable, type PostQuantumUse } from "@/lib/indexer/client";
import { useLabels } from "@/lib/labels";
import {
  ACTIVE_NETWORK,
  DEFAULT_NETWORK,
  NETWORKS,
  networkUrl,
} from "@/lib/network";
import { POST_QUANTUM_TEXT } from "@/lib/page-texts";
import { LATTICE, type Art } from "@/lib/pixel-drawings";
import { matching } from "@/lib/post-quantum";
import { postQuantumQuery } from "@/lib/queries";
import { explain } from "@/lib/search-problem";
import { useSeo } from "@/lib/seo";
import { KIND_NAMES, POST_QUANTUM_KINDS } from "@/lib/signature-kinds";
import { useNow } from "@/lib/use-now";

const TITLE = "Post-quantum signatures";
const ART: Art = { rows: LATTICE, className: "text-chart" };

const KINDS_HINT =
  "They are made with ML-DSA, a standard also known as FIPS 204. It has three security levels: 44, 65 and 87. A higher one is more secure, and costs more to store and to check.";

const SIZES: Record<(typeof POST_QUANTUM_KINDS)[number], string> = {
  ml_dsa_44: "2,420 bytes",
  ml_dsa_65: "3,309 bytes",
  ml_dsa_87: "4,627 bytes",
};

const STAT = {
  accounts: {
    index: 0,
    label: "Smart accounts",
    hint: "Smart accounts that signed this way at least once. Each account has its own rules, so it may accept other signatures as well.",
  },
  signatures: { index: 1, label: "Signatures", hint: KINDS_HINT },
  contracts: {
    index: 2,
    label: "Contracts",
    hint: "Contracts whose code can check a post-quantum signature. Some are smart accounts, others check for the accounts that ask them to.",
  },
  latest: { index: 3, label: "Last signature" },
};

const TABS = {
  accounts: {
    label: "Smart accounts",
    what: "smart account",
    search: "Search by address or name",
    hint: "The one that signed last comes first.",
  },
  signatures: {
    label: "Signatures",
    what: "signature",
    search: "Search by address, function or transaction",
    hint: "The newest comes first.",
  },
  contracts: {
    label: "Contracts",
    what: "contract",
    search: "Search by address or name",
    hint: "The one that took up its code last comes first.",
  },
};
const TAB_NAMES = ["accounts", "signatures", "contracts"] as const;

function Summary() {
  return (
    <p className="text-pretty text-muted-foreground">
      Signatures designed to resist quantum computers. Smart accounts on Stellar
      can use them since protocol 30.
    </p>
  );
}

function Stats({ use }: { use?: PostQuantumUse }) {
  const now = useNow();
  if (use === undefined) {
    return (
      <StatRow>
        {Object.values(STAT).map((stat) => (
          <StatSkeleton key={stat.label} {...stat} />
        ))}
      </StatRow>
    );
  }
  const { totals } = use;
  const latest = use.signatures.at(0)?.closedAt;
  return (
    <StatRow>
      <Stat
        {...STAT.accounts}
        value={totals.accounts.toLocaleString("en-US")}
        sub="signed this way"
      />
      <Stat
        {...STAT.signatures}
        value={totals.signatures.toLocaleString("en-US")}
        sub="accepted by the network"
      />
      <Stat
        {...STAT.contracts}
        value={totals.contracts.toLocaleString("en-US")}
        sub={`can check them, with ${count(totals.programs, "program")}`}
      />
      <Stat
        {...STAT.latest}
        value={latest === undefined ? "-" : formatAgo(latest, now)}
        sub={latest && formatTimestamp(latest)}
      />
    </StatRow>
  );
}

function Counted() {
  const query = useQuery(postQuantumQuery(ACTIVE_NETWORK));
  const { names } = useLabels();
  const [tab] = useTabParam([...TAB_NAMES]);
  const { choices, removed, type, pick } = useChoices();
  const { text, kinds } = choices;
  const use = query.data;
  const left = use && matching(use, choices, names);
  const shownTab = TAB_NAMES.find((name) => name === tab) ?? "accounts";
  const { what, search, hint } = TABS[shownTab];
  const shown = left?.[shownTab].length;

  function countWith(kind: (typeof POST_QUANTUM_KINDS)[number]) {
    return (
      use && matching(use, { text, kinds: [kind] }, names)[shownTab].length
    );
  }

  const total = use?.totals[shownTab] ?? 0;
  const isCut = use !== undefined && use[shownTab].length < total;
  const list = {
    title:
      shown !== undefined &&
      count(shown, what) +
        (isCut
          ? `, out of the newest ${use[shownTab].length.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`
          : ""),
    hint: `${hint} ${KINDS_HINT}`,
  };
  return (
    <EntityShell
      title={TITLE}
      art={ART}
      about={<Summary />}
      tabs={TAB_NAMES.map((value) => ({ value, label: TABS[value].label }))}
    >
      {query.isError ? (
        <NotLoaded
          what="the post-quantum signatures"
          about="the contracts"
          source="count"
          query={query}
        />
      ) : (
        <>
          <Stats use={use} />
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <SearchField label={search} text={text} onType={type} />
              <Menu
                icon={ListFilter}
                title="Show only"
                label={
                  kinds.length === 0
                    ? "All kinds"
                    : kinds.map((kind) => KIND_NAMES[kind]).join(", ")
                }
              >
                {POST_QUANTUM_KINDS.map((kind) => {
                  const isOn = kinds.includes(kind);
                  return (
                    <Box
                      key={kind}
                      isOn={isOn}
                      onFlip={() =>
                        pick(
                          POST_QUANTUM_KINDS.filter((other) =>
                            other === kind ? !isOn : kinds.includes(other),
                          ),
                        )
                      }
                      note={() => countWith(kind)}
                    >
                      {KIND_NAMES[kind]}
                      <span className="text-muted-foreground">
                        {SIZES[kind]}
                      </span>
                    </Box>
                  );
                })}
              </Menu>
            </div>
            {removed === undefined ? null : (
              <div role="alert">
                <Notice>
                  <span className="block font-medium">
                    {explain(removed).title}
                  </span>
                  {explain(removed).text}
                </Notice>
              </div>
            )}
          </div>
          {shown === 0 ? (
            <Explanation
              title={`No ${what} fits`}
              next={
                <button
                  type="button"
                  className="text-link transition-colors hover:text-link-hover"
                  onClick={() => {
                    type("");
                    pick([]);
                  }}
                >
                  Show all of them
                </button>
              }
            >
              <p>Nothing here has all that you are looking for.</p>
            </Explanation>
          ) : shownTab === "accounts" ? (
            <AccountList {...list} rows={left?.accounts} />
          ) : shownTab === "signatures" ? (
            <SignatureList {...list} rows={left?.signatures} />
          ) : (
            <ContractList {...list} rows={left?.contracts} />
          )}
        </>
      )}
    </EntityShell>
  );
}

function NotCounted() {
  const { label } = NETWORKS[DEFAULT_NETWORK];
  return (
    <EntityShell title={TITLE} art={ART} about={<Summary />}>
      <Explanation
        title={`They are listed on ${label} only`}
        next={
          <a
            href={networkUrl(window.location, DEFAULT_NETWORK)}
            className="text-link transition-colors hover:text-link-hover"
          >
            Open this page on {label}
          </a>
        }
      >
        <p>
          On {NETWORKS[ACTIVE_NETWORK].label} a transaction says how it was
          signed.
        </p>
      </Explanation>
    </EntityShell>
  );
}

/** Which contracts can check post-quantum signatures, and who signed with one. */
export function PostQuantumPage() {
  const isCounted = indexerAvailable(ACTIVE_NETWORK);
  useSeo({ ...POST_QUANTUM_TEXT, noindex: !isCounted });
  return isCounted ? <Counted /> : <NotCounted />;
}
