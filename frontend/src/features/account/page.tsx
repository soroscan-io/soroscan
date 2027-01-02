import type { ReactNode } from "react";
import { useMemo, useRef } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useParams } from "react-router";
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
import { NotLoaded, PartNotLoaded } from "@/components/explanation";
import { Columns, Message, Panel } from "@/components/panel";
import { StatRow } from "@/components/stat";
import { Skeleton } from "@/components/ui/skeleton";
import { WebsiteNotice } from "@/components/website";
import { When, WhenSwitch } from "@/components/when";
import { About, DataEntries } from "@/features/account/about";
import { Balances } from "@/features/account/balances";
import { History } from "@/features/account/history";
import { Issued } from "@/features/account/issued";
import { AccountStats, AccountStatsSkeleton } from "@/features/account/stats";
import { useEnd } from "@/features/account/use-end";
import { HORIZON_SPAN, IS_INDEXED } from "@/features/account/use-history-page";
import { AddressShell } from "@/features/address-shell";
import { KindBar, KindBarSkeleton } from "@/features/kind-bar";
import { TabLink, ValueBar, type EntityTab } from "@/features/entity-shell";
import { InvalidEntity } from "@/features/invalid-entity";
import { Missing } from "@/features/missing";
import {
  BriefRow,
  HistoryRowsSkeleton,
  HistoryTable,
  PagedPanel,
  Pager,
  PagerSkeleton,
} from "@/features/history-table";
import { useKinds } from "@/features/use-kinds";
import { questionsAbout } from "@/lib/ai/questions";
import { assetCodeOf } from "@/lib/activity";
import { codeQuery } from "@/lib/code-query";
import { formatMinute, formatSpan } from "@/lib/flow/text";
import { formatDay, formatDecimalDisplay } from "@/lib/format";
import { pastTransactionsQuery } from "@/lib/history-queries";
import { isFromStart, reaches } from "@/lib/indexer/client";
import { markOf, projectOf, reportOfWebsite, useLabels } from "@/lib/labels";
import type { LastSign } from "@/lib/last-sign";
import { accountText } from "@/lib/page-texts";
import { useSeo } from "@/lib/seo";
import {
  NotFoundError,
  type AccountRecord,
  type OfferAsset,
} from "@/lib/horizon/client";
import { ACTIVE_NETWORK, IS_LASTING } from "@/lib/network";
import {
  accountOffersQuery,
  accountOperationsQuery,
  accountQuery,
  newestTransactionQuery,
  oldestLedgerQuery,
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

// both are asked for at the same time, but a ledger can close in between
const SAME_TIME_MS = 60_000;

/** Whether an account only sent or paid for what came after its operations. */
function isForOthers(newest: string | null = null, operation?: string) {
  return (
    newest !== null &&
    (operation === undefined ||
      Date.parse(newest) - Date.parse(operation) > SAME_TIME_MS)
  );
}

const FOR_OTHERS = "this account only sent or paid for transactions of others";

/** What the account has been doing: at a glance, then the last few things. */
function LatestActivity({ address }: { address: string }) {
  const page = useQuery(
    accountOperationsQuery(ACTIVE_NETWORK, address, GLANCE),
  );
  const { data: newest } = useQuery(
    newestTransactionQuery(ACTIVE_NETWORK, address),
  );
  const records = page.data?._embedded.records;
  const rows = useMemo(
    () => groupByTransaction(records ?? []).map(presentEntry),
    [records],
  );
  const kinds = useKinds(rows);
  const span = spanOf(rows);
  const isQuiet = isForOthers(newest, records?.at(0)?.created_at);
  return (
    <Panel
      title="Latest activity"
      hint={
        rows.length < 2
          ? undefined
          : `How its last ${rows.length} transactions divide${span === undefined ? "" : `, all within ${span}`}.`
      }
      action={
        rows.length > 0 || IS_INDEXED ? (
          <TabLink tab="history">Full history</TabLink>
        ) : null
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
          {isQuiet
            ? `In ${HORIZON_SPAN} ${FOR_OTHERS}.`
            : `No activity in ${HORIZON_SPAN}.`}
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
          {isQuiet ? (
            <p className="text-muted-foreground">After these, {FOR_OTHERS}.</p>
          ) : null}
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

/** Says that an account is gone, and no more about when than is known. */
function Gone({ at, isClosing }: LastSign) {
  return (
    <p className="text-muted-foreground">
      {isClosing
        ? `This account was closed on ${formatMinute(at)}. What it did before that is still here.`
        : `There is no account at this address now. Its last known transaction was on ${formatMinute(at)}.`}
    </p>
  );
}

function NoAccount({
  address,
  search,
}: {
  address: string;
  /** what went through everything that is older than the history of Horizon */
  search: UseQueryResult<LastSign | null>;
}) {
  const { data: index } = useQuery({
    ...pastTransactionsQuery(ACTIVE_NETWORK, address),
    enabled: IS_INDEXED,
  });
  const { data: oldest } = useQuery({
    ...oldestLedgerQuery(ACTIVE_NETWORK),
    enabled: IS_INDEXED,
  });
  const isNew =
    index !== undefined &&
    oldest !== undefined &&
    isFromStart(index) &&
    reaches(index, oldest.sequence);
  // without the index nothing is older than what Horizon has
  const start =
    search.isError && oldest
      ? formatDay(Date.parse(oldest.closed_at))
      : "the oldest records that Soroscan can reach";
  return (
    <Missing
      found={{ type: "account", value: address }}
      title="There is no account at this address"
      next={
        search.isError ? (
          <PartNotLoaded what="older records" query={search} />
        ) : undefined
      }
    >
      <p>
        An address becomes an account when somebody sends the first XLM to it,
        usually at least 1 XLM. Nobody has done that yet
        {isNew ? "." : `, or the account was closed before ${start}.`}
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
  const account = useQuery(accountQuery(ACTIVE_NETWORK, ledgerAddress));
  const isReported = labels?.reports.has(ledgerAddress) ?? false;
  const website = reportOfWebsite(labels, account.data?.home_domain ?? "");
  const isMissing = account.error instanceof NotFoundError;
  const { last, isPending, payments, search } = useEnd(
    ledgerAddress,
    isMissing,
  );
  const isUnknown =
    isMissing && !isPending && last === undefined && payments.isSuccess;
  useSeo({
    ...accountText(
      id,
      markOf(labels, ledgerAddress),
      projectOf(labels, ledgerAddress),
    ),
    noindex: isUnknown || !IS_LASTING,
  });

  const history: EntityTab = {
    value: "history",
    label: "History",
    content: <History address={ledgerAddress} />,
  };
  const flow: EntityTab = {
    value: "flow",
    label: "Money flow",
    content: <MoneyFlowTab address={ledgerAddress} />,
  };
  const allTabs = (details: ReactNode): EntityTab[] => [
    { value: "details", label: "Details", content: details },
    history,
    flow,
    {
      value: "offers",
      label: "Offers",
      content: <Offers address={ledgerAddress} />,
    },
  ];

  let tabs: EntityTab[] | undefined;
  let end: ReactNode;
  let message: ReactNode;
  if (account.isPending || isPending) {
    tabs = allTabs(<DetailsSkeleton />);
  } else if (account.isSuccess) {
    tabs = allTabs(<Details account={account.data} muxed={muxed} />);
  } else if (isMissing && last) {
    // money is followed through the payments that Horizon still has
    tabs = payments.data?.count === 0 ? [history] : [history, flow];
    end = <Gone {...last} />;
  } else if (isUnknown) {
    message = <NoAccount address={ledgerAddress} search={search} />;
  } else {
    message = (
      <NotLoaded what="this account" query={isMissing ? payments : account} />
    );
  }

  return (
    <AddressShell
      address={ledgerAddress}
      shown={id}
      sort="account"
      notice={
        <>
          {isReported || website === undefined ? null : (
            <WebsiteNotice website={website} whose="that this account names" />
          )}
          {end}
        </>
      }
      questions={
        isUnknown ? undefined : questionsAbout({ kind: "account", isReported })
      }
      tabs={tabs}
    >
      {message}
    </AddressShell>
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
