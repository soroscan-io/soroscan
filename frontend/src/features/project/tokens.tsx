import type { ReactNode, Ref } from "react";
import {
  useQueries,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { AssetLink } from "@/components/asset-link";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  StackedWord,
  type Column,
} from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { ShowRest } from "@/components/show-more";
import { UntrustedText } from "@/components/untrusted-text";
import { ValueBar } from "@/features/entity-shell";
import { assetMetaQuery, whatItIs } from "@/lib/asset-meta";
import { supplyParts } from "@/lib/asset-supply";
import { formatLarge } from "@/lib/flow/text";
import { NotFoundError, type AssetStatRecord } from "@/lib/horizon/client";
import type { IssuedToken } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { assetStatQuery } from "@/lib/queries";
import { holdersOf } from "@/lib/same-code";
import { useShortList } from "@/lib/use-short-list";
import { cn } from "@/lib/utils";

const TITLE = "Tokens";
const AT_ONCE = 10; // Horizon is asked once for each token that is shown

const COLUMNS: Column[] = [
  { label: "Token" },
  { label: "What it is" },
  { label: "Holders", numeric: true, tight: true },
  { label: "Supply", numeric: true, tight: true },
];

/** Whether it could not be read. A token that nobody holds is none of that. */
function isLost({ error }: UseQueryResult<AssetStatRecord>): boolean {
  return error !== null && !(error instanceof NotFoundError);
}

function TokenRow({
  ref,
  token: { code, issuer },
  stat,
}: {
  ref?: Ref<HTMLTableRowElement>;
  token: IssuedToken;
  stat: UseQueryResult<AssetStatRecord>;
}) {
  const meta = useQuery(assetMetaQuery(ACTIVE_NETWORK, code, issuer));
  const words = whatItIs(code, meta.data);
  // as wide as the longest can be, so that no column moves for it
  const numberOf = (
    room: string,
    show: (all: AssetStatRecord) => ReactNode,
  ) => (
    <span className={cn("block font-mono stacked:min-w-0", room)}>
      {stat.isPending ? (
        <ValueBar className="ms-auto h-4 w-16" />
      ) : isLost(stat) ? (
        <NoValue />
      ) : (
        show(stat.data ?? ({} as AssetStatRecord))
      )}
    </span>
  );
  return (
    <DataRow ref={ref}>
      <DataCell className="w-1/4 stacked:basis-full">
        <AssetLink
          code={code}
          issuer={issuer}
          showDomain={false}
          className="w-fit"
        />
      </DataCell>
      <DataCell className="w-3/4 max-w-0 text-pretty stacked:max-w-none stacked:basis-full stacked:pt-1 stacked:text-muted-foreground">
        {meta.isPending ? (
          <ValueBar className="h-4 w-36 max-w-full" />
        ) : words === undefined ? (
          <NoValue />
        ) : (
          <UntrustedText value={words} />
        )}
      </DataCell>
      <DataCell numeric tight className="stacked:ms-0 stacked:pt-1.5">
        {numberOf("min-w-[9ch]", (all) => {
          const holders = holdersOf(all);
          return (
            <>
              {holders.toLocaleString("en-US")}
              <StackedWord>
                {holders === 1 ? " holder" : " holders"}
              </StackedWord>
            </>
          );
        })}
      </DataCell>
      <DataCell numeric tight className="stacked:pt-1.5">
        {numberOf("min-w-[13ch]", (all) => (
          <>
            <StackedWord>supply </StackedWord>
            {formatLarge(supplyParts(all).total)}
          </>
        ))}
      </DataCell>
    </DataRow>
  );
}

/** The tokens of a project: what each one is, and how far it has spread. */
export function Tokens({ tokens }: { tokens: IssuedToken[] }) {
  const list = useShortList(TITLE, {
    total: tokens.length,
    atFirst: AT_ONCE,
    atOnce: AT_ONCE,
  });
  const shown = tokens.slice(0, list.shown);
  const stats = useQueries({
    queries: shown.map((token) => assetStatQuery(ACTIVE_NETWORK, token)),
  });
  const lost = stats.filter(isLost);
  return (
    <Panel
      title={TITLE}
      hint="What it is are the words of whoever issues it. Holders are the accounts that agreed to hold it, and supply is all of it there is."
    >
      <DataTable columns={COLUMNS} stacks>
        {shown.map((token, index) => (
          <TokenRow
            key={`${token.code}-${token.issuer}`}
            ref={list.refOf(index)}
            token={token}
            stat={stats[index]}
          />
        ))}
      </DataTable>
      {lost.length === 0 ? null : (
        <div className="pt-3">
          <PartNotLoaded
            what="all holders and supplies"
            query={{
              error: lost[0].error,
              isFetching: lost.some(({ isFetching }) => isFetching),
              refetch: () => Promise.all(lost.map(({ refetch }) => refetch())),
            }}
          />
        </div>
      )}
      <ShowRest list={list} />
    </Panel>
  );
}
