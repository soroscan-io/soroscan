import type { ReactNode } from "react";
import { useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "react-router";
import { Address } from "@/components/address";
import {
  AddressLabel,
  MemoNotice,
  WarningNotice,
} from "@/components/address-label";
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
import { NotLoaded, PartNotLoaded } from "@/components/explanation";
import { Columns, Message, Panel } from "@/components/panel";
import { StatRow } from "@/components/stat";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { WebsiteNotice } from "@/components/website";
import { When, WhenSwitch } from "@/components/when";
import { About, DataEntries } from "@/features/account/about";
import { Balances } from "@/features/account/balances";
import { Issued } from "@/features/account/issued";
import { AccountStats, AccountStatsSkeleton } from "@/features/account/stats";
import { KindBar, KindBarSkeleton } from "@/features/kind-bar";
import {
  EntityShell,
  TabLink,
  ValueBar,
  type EntityTab,
} from "@/features/entity-shell";
import { InvalidEntity } from "@/features/invalid-entity";
import { Missing } from "@/features/missing";
import {
  BriefRow,
  HistoryRow,
  HistoryRowsSkeleton,
  HistorySkeleton,
  HistoryTable,
  PagedPanel,
  Pager,
  PagerSkeleton,
} from "@/features/history-table";
import { useKinds } from "@/features/use-kinds";
import { assetCodeOf } from "@/lib/activity";
import { codeQuery } from "@/lib/code-query";
import { paymentsQuery } from "@/lib/flow/queries";
import { formatMinute, formatSpan } from "@/lib/flow/text";
import { formatDecimalDisplay, truncateMiddle } from "@/lib/format";
import { identiconFace } from "@/lib/identicon";
import { markOf, reportOfWebsite, useLabels, warningOf } from "@/lib/labels";
import { useSeo } from "@/lib/seo";
import {
  NotFoundError,
  type AccountRecord,
  type OfferAsset,
} from "@/lib/horizon/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  accountOffersQuery,
  accountOperationsQuery,
  accountQuery,
} from "@/lib/queries";
import { resolveMuxed, type MuxedAddress } from "@/lib/muxed";
import { readId } from "@/lib/search";
import {
  GLANCE,
  groupByTransaction,
  HISTORY_PAGE,
  presentEntry,
  type PresentedEntry,
} from "@/lib/history";
import { useCursorPages } from "@/lib/use-cursor-pages";
import { cn } from "@/lib/utils";

// stacked, each side of the offer gets a line, and the figures the last one
const OWN_LINE = "stacked:basis-full";
const LAST_LINE = "stacked:ms-0 stacked:text-left";

const OFFER_COLUMNS: Column[] = [
  { label: "Selling", className: OWN_LINE },
  { label: "Buying", className: OWN_LINE },
  { label: "Amount", numeric: true, className: LAST_LINE },
  { label: "Price", numeric: true, className: "stacked:hidden" },
  {
    label: "Age",
    title: <WhenSwitch />,
    numeric: true,
    tight: true,
  },
];

function OfferSide({
  word,
  asset,
}: {
  /** says which side of the offer it is */
  word: string;
  asset: OfferAsset;
}) {
  const code = assetCodeOf(asset.asset_type, asset.asset_code);
  if (code === undefined) {
    return <span className="text-muted-foreground">pool share</span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <StackedWord>{word}</StackedWord>
      <AssetLink code={code} issuer={asset.asset_issuer} showDomain={false} />
      {asset.asset_issuer === undefined ? null : (
        <Address value={asset.asset_issuer} />
      )}
    </span>
  );
}

function OffersSkeleton() {
  return (
    <PagedPanel>
      <PagerSkeleton />
      <TableSkeleton columns={OFFER_COLUMNS} rows={4} stacks />
    </PagedPanel>
  );
}

/**
 * What the account has standing on the order book: money it still holds but
 * has already promised, which neither the balances nor the history shows.
 */
function Offers({ address }: { address: string }) {
  const pages = useCursorPages();
  const top = useRef<HTMLDivElement>(null);
  const page = useQuery(
    accountOffersQuery(ACTIVE_NETWORK, address, HISTORY_PAGE, pages.cursor),
  );
  if (page.isPending) {
    return <OffersSkeleton />;
  }
  if (page.isError) {
    return <PartNotLoaded what="the offers of this account" query={page} />;
  }
  const records = page.data._embedded.records;
  if (records.length === 0) {
    return (
      <Message>This account has nothing standing on the order book.</Message>
    );
  }
  return (
    <PagedPanel ref={top}>
      <Pager
        pages={pages}
        records={records.length}
        pageSize={HISTORY_PAGE}
        lastToken={records[records.length - 1]?.paging_token}
        onMove={() => top.current?.scrollIntoView({ block: "start" })}
      />
      <DataTable columns={OFFER_COLUMNS} stacks>
        {records.map((offer) => (
          <DataRow key={offer.id}>
            <DataCell className={OWN_LINE}>
              <OfferSide word="Sells" asset={offer.selling} />
            </DataCell>
            <DataCell className={OWN_LINE}>
              <OfferSide word="for" asset={offer.buying} />
            </DataCell>
            <DataCell numeric className={cn("font-mono", LAST_LINE)}>
              {formatDecimalDisplay(offer.amount, 7)}
              <StackedWord>
                {" "}
                at {formatDecimalDisplay(offer.price, 7)} each
              </StackedWord>
            </DataCell>
            <DataCell numeric className="font-mono stacked:hidden">
              {formatDecimalDisplay(offer.price, 7)}
            </DataCell>
            <DataCell numeric tight className="text-muted-foreground">
              {offer.last_modified_time === undefined ? (
                <NoValue />
              ) : (
                <When at={offer.last_modified_time} />
              )}
            </DataCell>
          </DataRow>
        ))}
      </DataTable>
    </PagedPanel>
  );
}

const NEWEST = 5;

/** How much time a list covers, from its newest entry to its oldest. */
function spanOf(rows: PresentedEntry[]): string | undefined {
  const [newest, oldest] = [rows.at(0), rows.at(-1)].map((row) =>
    Date.parse(row?.entry.operations[0].created_at ?? ""),
  );
  return Number.isNaN(newest - oldest)
    ? undefined
    : formatSpan(newest - oldest);
}

/** What the account has been doing: at a glance, then the last few things. */
function LatestActivity({ address }: { address: string }) {
  const page = useQuery(
    accountOperationsQuery(ACTIVE_NETWORK, address, GLANCE),
  );
  const records = page.data?._embedded.records;
  const rows = useMemo(
    () => groupByTransaction(records ?? []).map(presentEntry),
    [records],
  );
  const kinds = useKinds(rows);
  const span = spanOf(rows);
  return (
    <Panel
      title="Latest activity"
      hint={
        rows.length < 2
          ? undefined
          : `How its last ${rows.length} transactions divide${span === undefined ? "" : `, all within ${span}`}.`
      }
      action={
        rows.length === 0 ? null : <TabLink tab="history">Full history</TabLink>
      }
    >
      {page.isPending ? (
        <div className="flex flex-col gap-4">
          <KindBarSkeleton />
          <HistoryRowsSkeleton rows={NEWEST} account={address} isBrief />
        </div>
      ) : page.isError ? (
        <PartNotLoaded what="what it did last" query={page} />
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground">
          The public history has no activity of this account.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <KindBar {...kinds} />
          <HistoryTable account={address} isBrief>
            {rows
              .filter(kinds.isPicked)
              .slice(0, NEWEST)
              .map(({ entry }) => (
                <BriefRow
                  key={entry.hash + entry.lastToken}
                  entry={entry}
                  account={address}
                />
              ))}
          </HistoryTable>
        </div>
      )}
    </Panel>
  );
}

function Details({
  account,
  muxed,
}: {
  account: AccountRecord;
  muxed?: MuxedAddress;
}) {
  return (
    <>
      <Panel>
        <StatRow>
          <AccountStats account={account} />
        </StatRow>
      </Panel>
      <Columns
        aside={
          <>
            <About account={account} muxed={muxed} />
            <DataEntries entries={Object.entries(account.data ?? {})} />
          </>
        }
      >
        <Balances account={account} />
        <LatestActivity address={account.account_id} />
        <Issued address={account.account_id} />
      </Columns>
    </>
  );
}

function History({ address }: { address: string }) {
  const pages = useCursorPages();
  const top = useRef<HTMLDivElement>(null);
  const page = useQuery(
    accountOperationsQuery(ACTIVE_NETWORK, address, HISTORY_PAGE, pages.cursor),
  );
  const client = useQueryClient();
  const records = page.data?._embedded.records;
  const entries =
    records === undefined ? undefined : groupByTransaction(records);
  const nextCursor =
    records?.length === HISTORY_PAGE
      ? entries?.[entries.length - 1]?.lastToken
      : undefined;

  // one page ahead is one request that is almost always wanted next, so it
  // is fetched while the reader is still on this one
  useEffect(() => {
    if (nextCursor === undefined) {
      return;
    }
    void client.prefetchQuery(
      accountOperationsQuery(ACTIVE_NETWORK, address, HISTORY_PAGE, nextCursor),
    );
  }, [client, address, nextCursor]);

  if (page.isPending) {
    return <HistorySkeleton account={address} />;
  }
  if (page.isError) {
    return <PartNotLoaded what="the history of this account" query={page} />;
  }
  if (records === undefined || entries === undefined || entries.length === 0) {
    return (
      <Message>
        {pages.cursor === undefined
          ? "The public history has no activity of this account."
          : "No activity on this page of the account's history."}
      </Message>
    );
  }
  return (
    <PagedPanel ref={top}>
      <Pager
        pages={pages}
        records={records.length}
        pageSize={HISTORY_PAGE}
        lastToken={entries[entries.length - 1]?.lastToken}
        onMove={() => top.current?.scrollIntoView({ block: "start" })}
      />
      <div className="rows-in">
        <HistoryTable account={address}>
          {entries.map((entry) => (
            <HistoryRow
              key={entry.hash + entry.lastToken}
              entry={entry}
              account={address}
            />
          ))}
        </HistoryTable>
      </div>
    </PagedPanel>
  );
}

function PanelSkeleton({ title, rows }: { title: string; rows: number }) {
  return (
    <Panel title={title}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-3 py-3">
          <Skeleton className="size-8 rounded-full" />
          <ValueBar className="w-24" />
          <ValueBar className="ms-auto w-32" />
        </div>
      ))}
    </Panel>
  );
}

function DetailsSkeleton() {
  return (
    <>
      <Panel>
        <StatRow>
          <AccountStatsSkeleton />
        </StatRow>
      </Panel>
      <Columns aside={<PanelSkeleton title="About this account" rows={4} />}>
        <PanelSkeleton title="Balances" rows={3} />
        <PanelSkeleton title="Latest activity" rows={5} />
      </Columns>
    </>
  );
}

const moneyFlowQuery = codeQuery(
  "money-flow",
  () => import("@/features/account/flow/money-flow"),
);

function MoneyFlowTab({ address }: { address: string }) {
  const code = useQuery(moneyFlowQuery);
  if (code.isError) {
    return <PartNotLoaded what="the money flow" query={code} />;
  }
  if (code.data === undefined) {
    return <Skeleton className="h-96 rounded-lg" />;
  }
  const { MoneyFlow } = code.data;
  return <MoneyFlow address={address} />;
}

function NoAccount({ address }: { address: string }) {
  return (
    <Missing
      found={{ type: "account", value: address }}
      title="There is no account at this address"
    >
      <p>
        An address becomes an account when somebody sends the first XLM to it,
        usually at least 1 XLM. Nobody has done that yet, or the account was
        closed before the oldest records that Soroscan can reach.
      </p>
      <p>
        If you expected something here, compare the first and the last
        characters with where the address came from.
      </p>
    </Missing>
  );
}

function Account({ id }: { id: string }) {
  const labels = useLabels();
  // an M address is one real account plus a subaccount id. Everything on
  // chain belongs to the account, and Horizon rejects the M form outright,
  // so the id is set aside and the lookup uses the account
  const muxed = resolveMuxed(id);
  const ledgerAddress = muxed?.base ?? id;
  const mark = markOf(labels, ledgerAddress);
  const { known } = mark;

  const account = useQuery(accountQuery(ACTIVE_NETWORK, ledgerAddress));
  const website = reportOfWebsite(labels, account.data?.home_domain ?? "");
  // nothing can pay or be paid by an account that does not exist, so one
  // with payments was closed, and the last of them is when
  const isMissing = account.error instanceof NotFoundError;
  const past = useQuery({
    ...paymentsQuery(ACTIVE_NETWORK, {
      address: ledgerAddress,
      order: "desc",
      pages: 1,
    }),
    enabled: isMissing,
  });
  const isUnknown =
    isMissing && past.isSuccess && past.data.first === undefined;
  useSeo({
    title: `Account ${truncateMiddle(id, 6)} - Soroscan`,
    description:
      "A Stellar account on Soroscan: balances, transactions, and Soroban activity.",
    noindex: isUnknown,
  });

  const activity: EntityTab[] = [
    {
      value: "history",
      label: "History",
      content: <History address={ledgerAddress} />,
    },
    {
      value: "flow",
      label: "Money flow",
      content: <MoneyFlowTab address={ledgerAddress} />,
    },
  ];
  const allTabs = (details: ReactNode): EntityTab[] => [
    { value: "details", label: "Details", content: details },
    ...activity,
    {
      value: "offers",
      label: "Offers",
      content: <Offers address={ledgerAddress} />,
    },
  ];

  let tabs: EntityTab[] | undefined;
  let closed: ReactNode;
  let message: ReactNode;
  if (account.isPending || (isMissing && past.isPending)) {
    tabs = allTabs(<DetailsSkeleton />);
  } else if (account.isSuccess) {
    tabs = allTabs(<Details account={account.data} muxed={muxed} />);
  } else if (isUnknown) {
    message = <NoAccount address={ledgerAddress} />;
  } else if (past.data?.first === undefined) {
    message = (
      <NotLoaded what="this account" query={isMissing ? past : account} />
    );
  } else {
    tabs = activity;
    closed = (
      <p className="text-muted-foreground">
        This account was closed on {formatMinute(past.data.first.at)}. What it
        did before that is still here.
      </p>
    );
  }

  return (
    <EntityShell
      title={
        known === undefined ? (
          "Account"
        ) : (
          <UntrustedText value={known.name} maxLength={60} />
        )
      }
      art={identiconFace(ledgerAddress) ?? undefined}
      hasWarning={warningOf(mark) !== undefined}
      identifier={
        <>
          {known?.tags?.includes("memo-required") ? <MemoNotice /> : null}
          <Address value={id} full byKind />
        </>
      }
      summary={<AddressLabel address={ledgerAddress} />}
      notice={
        <>
          <WarningNotice mark={mark} subject="account" />
          {mark.report === undefined && website !== undefined ? (
            <WebsiteNotice website={website} whose="that this account names" />
          ) : null}
          {closed}
        </>
      }
      tabs={tabs}
    >
      {message}
    </EntityShell>
  );
}

export function AccountPage() {
  const { address = "" } = useParams();
  return readId(address)?.type === "account" ? (
    <Account key={address} id={address} />
  ) : (
    <InvalidEntity expected="account" value={address} />
  );
}
