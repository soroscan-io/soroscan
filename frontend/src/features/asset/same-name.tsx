import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  StackedWord,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import { Explanation, NotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { ShowMore } from "@/components/show-more";
import { Website } from "@/components/website";
import { EntityShell, ValueBar } from "@/features/entity-shell";
import { useAssetMeta } from "@/lib/asset-meta";
import type { AssetStatRecord } from "@/lib/horizon/client";
import { reportOfWebsite, useLabels } from "@/lib/labels";
import { wellKnownAs } from "@/lib/market";
import { hasMarket, sameCodeQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK, appPath, NETWORKS } from "@/lib/network";
import { COIN, type Art } from "@/lib/pixel-drawings";
import { holdersOf } from "@/lib/same-code";
import { useSeo } from "@/lib/seo";

const ART: Art = { rows: COIN, className: "text-chart" };

const COLUMNS: Column[] = [
  { label: "Token" },
  { label: "Issued by", below: true },
  { label: "Website", className: "stacked:hidden" },
  { label: "Holders", numeric: true, tight: true },
];

const AT_FIRST = 10;
const MORE = 25;

function Token({ token }: { token: AssetStatRecord }) {
  const { asset_code: code, asset_issuer: issuer } = token;
  const website = useAssetMeta(code, issuer)?.domain;
  const isReported = reportOfWebsite(useLabels(), website ?? "") !== undefined;
  return (
    <DataRow>
      <DataCell>
        <AssetLink code={code} issuer={issuer} showDomain={false} />
      </DataCell>
      <DataCell below>
        <Address value={issuer} />
      </DataCell>
      {/* where there is no room for it, only a warning gets a line */}
      <DataCell
        below={isReported}
        className={isReported ? undefined : "stacked:hidden"}
      >
        {website === undefined ? (
          <NoValue />
        ) : (
          <Website name={website} maxLength={40} />
        )}
      </DataCell>
      <DataCell numeric tight className="font-mono">
        {holdersOf(token).toLocaleString("en-US")}
        <StackedWord> holders</StackedWord>
      </DataCell>
    </DataRow>
  );
}

function Tokens({ tokens }: { tokens: AssetStatRecord[] }) {
  const [shown, setShown] = useState(AT_FIRST);
  const hidden = tokens.length - shown;
  return (
    <Panel>
      <DataTable columns={COLUMNS} stacks>
        {tokens.slice(0, shown).map((token) => (
          <Token key={token.asset_issuer} token={token} />
        ))}
      </DataTable>
      {hidden > 0 ? (
        <ShowMore onClick={() => setShown(shown + MORE)}>
          Show {Math.min(hidden, MORE)} more of {hidden.toLocaleString("en-US")}
        </ShowMore>
      ) : null}
    </Panel>
  );
}

/** Capitals make another name, and this may not be the one that is meant. */
function OtherSpelling({ code }: { code: string }) {
  const known = hasMarket(ACTIVE_NETWORK) ? wellKnownAs(code) : undefined;
  const usual = known?.code ?? code.toUpperCase();
  const { data: others = [] } = useQuery({
    ...sameCodeQuery(ACTIVE_NETWORK, usual),
    enabled: usual !== code,
  });
  return usual === code || others.length === 0 ? null : (
    <Link
      to={appPath(`/asset/${usual}`)}
      className="text-link transition-colors hover:text-link-hover"
    >
      Show the tokens named {usual} instead
    </Link>
  );
}

function introOf(count: number): string {
  const rule = "Anybody can make a token and pick its name";
  return count < 2
    ? `${rule}, so there can be another one with this name tomorrow.`
    : `${rule}, so ${count.toLocaleString("en-US")} of them have this one. The one that most accounts hold comes first.`;
}

/** Every token with one name, for a visitor who knows nothing but the name. */
export function TokensNamed({ code }: { code: string }) {
  const tokens = useQuery(sameCodeQuery(ACTIVE_NETWORK, code));
  const isNone = tokens.data?.length === 0;
  useSeo({
    title: `Tokens named ${code} - Soroscan`,
    description: `Every token on Stellar that is named ${code}, who issued it, and how many accounts hold it.`,
    noindex: isNone,
  });
  if (isNone || tokens.isError) {
    return (
      <EntityShell title={`Tokens named ${code}`} art={ART}>
        {tokens.isError ? (
          <NotLoaded what="these tokens" query={tokens} />
        ) : (
          <Explanation
            title={`No token on ${NETWORKS[ACTIVE_NETWORK].label} is named ${code}`}
            next={<OtherSpelling code={code} />}
          >
            <p>Check the spelling. Capital letters count too.</p>
          </Explanation>
        )}
      </EntityShell>
    );
  }
  return (
    <EntityShell
      title={`Tokens named ${code}`}
      art={ART}
      about={
        <>
          {tokens.isPending ? (
            <ValueBar className="w-full max-w-96" />
          ) : (
            <p className="max-w-prose text-pretty text-muted-foreground">
              {introOf(tokens.data.length)}
            </p>
          )}
          <OtherSpelling code={code} />
        </>
      }
    >
      {tokens.isPending ? (
        <Panel>
          <TableSkeleton columns={COLUMNS} stacks />
        </Panel>
      ) : (
        <Tokens tokens={tokens.data} />
      )}
    </EntityShell>
  );
}
