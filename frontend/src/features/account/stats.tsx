import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { Address } from "@/components/address";
import { SegmentedBar, Swatch, type Segment } from "@/components/segmented-bar";
import { Stat, StatSkeleton } from "@/components/stat";
import { HORIZON_SPAN } from "@/features/account/use-history-page";
import { xlmBreakdown } from "@/lib/account";
import {
  count,
  formatGlance,
  formatMinute,
  formatWorth,
} from "@/lib/flow/text";
import { decimalToStroops, formatAgo, formatAmount } from "@/lib/format";
import { GLANCE } from "@/lib/history";
import type { AccountRecord } from "@/lib/horizon/client";
import { useLabels } from "@/lib/labels";
import { XLM } from "@/lib/market";
import { hasMarket, worthQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  accountOpeningQuery,
  accountOperationsQuery,
  newestTransactionQuery,
} from "@/lib/queries";
import { useNow } from "@/lib/use-now";

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  balance: {
    index: 0,
    label: "XLM balance",
    hint: "What the account holds. The network keeps some of it reserved for the entries of the account, and XLM promised in offers cannot be spent either.",
    className: "max-sm:col-span-full",
  },
  opened: {
    index: 1,
    label: "Opened",
    hint: "Whoever sends the first XLM opens an account. That can be its owner, or a service such as an exchange that somebody withdrew from.",
    className: "max-sm:col-span-full",
  },
  activity: {
    index: 2,
    label: "Last activity",
    hint: "The newest transaction of this account, whether it sent something, received it or paid for it.",
  },
  tokens: {
    index: 3,
    label: "Tokens",
    hint: "Assets other than XLM that this account holds some of. A token can carry any name, so what counts is who issued it.",
  },
};

function Balance({ account }: { account: AccountRecord }) {
  const breakdown = xlmBreakdown(account);
  const { data: worth } = useQuery({
    ...worthQuery(
      ACTIVE_NETWORK,
      XLM,
      breakdown?.total ?? 0n,
      true,
      account.id,
    ),
    enabled: hasMarket(ACTIVE_NETWORK) && breakdown !== undefined,
  });
  if (breakdown === undefined) {
    return <Stat {...STAT.balance} value="0 XLM" />;
  }
  const segments: Segment[] = [
    {
      label: "spendable",
      amount: breakdown.spendable,
      color: "bg-chart",
    },
    {
      label: "reserved",
      amount: breakdown.reserved,
      color: "bg-muted-foreground/70",
    },
    {
      label: "in offers",
      amount: breakdown.liabilities,
      color: "bg-violet-500",
    },
  ];
  return (
    <Stat
      {...STAT.balance}
      value={`${formatGlance(breakdown.total)} XLM`}
      sub={
        <>
          {worth ? <p>{formatWorth(worth)}</p> : null}
          <SegmentedBar segments={segments} className="my-2 max-w-60" />
          <ul>
            {segments
              .filter(
                ({ label, amount }) => label === "spendable" || amount > 0n,
              )
              .map(({ label, amount, color }) => (
                <li key={label} className="flex items-center gap-2">
                  <Swatch color={color} />
                  {formatAmount(String(amount))} {label}
                </li>
              ))}
          </ul>
        </>
      }
    />
  );
}

function Opened({ account }: { account: AccountRecord }) {
  const now = useNow();
  const opening = useQuery(
    accountOpeningQuery(ACTIVE_NETWORK, account.account_id, account.sequence),
  );
  if (opening.isPending) {
    return <StatSkeleton {...STAT.opened} lines={2} />;
  }
  if (opening.isError || opening.data === null) {
    return (
      <Stat
        {...STAT.opened}
        value="-"
        sub={opening.isError ? "could not be looked up right now" : "not known"}
      />
    );
  }
  const { at, by } = opening.data;
  return (
    <Stat
      {...STAT.opened}
      value={formatAgo(at, now)}
      sub={
        <>
          {formatMinute(at)}
          {by === undefined ? null : (
            <span className="flex flex-wrap items-baseline gap-x-1.5">
              by <Address value={by} />
            </span>
          )}
        </>
      }
    />
  );
}

function Activity({ address }: { address: string }) {
  const now = useNow();
  const history = useQuery(
    accountOperationsQuery(ACTIVE_NETWORK, address, GLANCE),
  );
  // among its operations are none of those that it only sent or paid for
  const newest = useQuery(newestTransactionQuery(ACTIVE_NETWORK, address));
  if (history.isPending || newest.isPending) {
    return <StatSkeleton {...STAT.activity} lines={1} />;
  }
  const at = [history.data?._embedded.records[0]?.created_at, newest.data]
    .filter((time) => typeof time === "string")
    .toSorted()
    .at(-1);
  if (at === undefined) {
    return (
      <Stat
        {...STAT.activity}
        value="-"
        sub={
          history.isError || newest.isError
            ? "could not be looked up right now"
            : `none in ${HORIZON_SPAN}`
        }
      />
    );
  }
  return (
    <Stat
      {...STAT.activity}
      value={formatAgo(at, now)}
      sub={formatMinute(at)}
    />
  );
}

function Tokens({ account }: { account: AccountRecord }) {
  const { reports } = useLabels();
  const tokens = account.balances.filter(
    ({ asset_type }) => asset_type !== "native",
  );
  const held = tokens.filter(
    ({ balance }) => (decimalToStroops(balance) ?? 0n) > 0n,
  );
  const reported = held.filter(
    ({ asset_issuer }) =>
      asset_issuer !== undefined && reports.has(asset_issuer),
  ).length;
  const empty = tokens.length - held.length;
  return (
    <Stat
      {...STAT.tokens}
      value={held.length.toLocaleString("en-US")}
      sub={
        reported > 0 ? (
          <span className="flex items-center gap-1.5 text-destructive">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            {reported === held.length ? "all" : reported} from reported issuers
          </span>
        ) : empty > 0 ? (
          `and ${count(empty, "empty one")}`
        ) : undefined
      }
    />
  );
}

/** What most readers came for: how much, how old, still in use, what else. */
export function AccountStats({ account }: { account: AccountRecord }) {
  return (
    <>
      <Balance account={account} />
      <Opened account={account} />
      <Activity address={account.account_id} />
      <Tokens account={account} />
    </>
  );
}

export function AccountStatsSkeleton() {
  return (
    <>
      <StatSkeleton {...STAT.balance} lines={4} />
      <StatSkeleton {...STAT.opened} lines={2} />
      <StatSkeleton {...STAT.activity} />
      <StatSkeleton {...STAT.tokens} />
    </>
  );
}
