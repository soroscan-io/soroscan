import { useState } from "react";
import {
  useQueries,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { Lock, Waves } from "lucide-react";
import { Address } from "@/components/address";
import { AssetLogo } from "@/components/asset-icon";
import { AssetLink } from "@/components/asset-link";
import { Panel } from "@/components/panel";
import { ShowMore } from "@/components/show-more";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { sortedBalances } from "@/lib/account";
import { assetCodeOf } from "@/lib/activity";
import { formatWorth } from "@/lib/flow/text";
import {
  decimalToStroops,
  formatDecimalDisplay,
  MAX_AMOUNT,
  truncateMiddle,
} from "@/lib/format";
import type { AccountRecord, BalanceRecord } from "@/lib/horizon/client";
import { labelsQuery, NO_LABELS } from "@/lib/labels";
import { hasMarket, worthQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";

const AT_ONCE = 20;

function Logo({ balance }: { balance: BalanceRecord }) {
  const code = assetCodeOf(balance.asset_type, balance.asset_code);
  return code === undefined ? (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
    >
      <Waves className="size-4" />
    </span>
  ) : (
    <AssetLogo code={code} issuer={balance.asset_issuer} size={32} />
  );
}

function Name({ balance }: { balance: BalanceRecord }) {
  const code = assetCodeOf(balance.asset_type, balance.asset_code);
  return code === undefined ? (
    <span className="font-medium">Share of a liquidity pool</span>
  ) : (
    <AssetLink
      code={code}
      issuer={balance.asset_issuer}
      showDomain={false}
      bare
      className="font-medium"
    />
  );
}

function Origin({ balance }: { balance: BalanceRecord }) {
  const { asset_issuer: issuer, liquidity_pool_id: pool } = balance;
  if (issuer !== undefined) {
    return (
      <span className="flex items-baseline gap-x-1.5">
        <span className="max-sm:sr-only">issued by</span>{" "}
        <Address value={issuer} />
      </span>
    );
  }
  return pool === undefined ? (
    <span>Stellar's own coin</span>
  ) : (
    <UntrustedText value={truncateMiddle(pool)} className="font-mono" />
  );
}

function isPool({ asset_type }: BalanceRecord): boolean {
  return asset_type === "liquidity_pool_shares";
}

function isEmpty({ balance }: BalanceRecord): boolean {
  return (decimalToStroops(balance) ?? 0n) === 0n;
}

/** Whether the issuer took away the right to send it. */
function isFrozen(balance: BalanceRecord): boolean {
  return (
    balance.is_authorized === false && !isPool(balance) && !isEmpty(balance)
  );
}

function Worth({
  query: { data, isFetching },
}: {
  query: UseQueryResult<bigint | null>;
}) {
  if (data === undefined) {
    return isFetching ? (
      <span className="flex h-[1lh] items-center">
        <Skeleton className="h-4 w-24" />
      </span>
    ) : null;
  }
  return data === null ? "no buyer" : formatWorth(data);
}

/** Everything an account holds, with what the market pays for it. */
export function Balances({ account }: { account: AccountRecord }) {
  const [limit, setLimit] = useState(AT_ONCE);
  const labels = useQuery(labelsQuery(ACTIVE_NETWORK));
  const { names } = labels.data ?? NO_LABELS;
  const balances = sortedBalances(account);
  const shown = balances.slice(0, limit);
  const isPriced = (balance: BalanceRecord) =>
    !isPool(balance) && !isEmpty(balance) && !isFrozen(balance);
  const worths = useQueries({
    queries: shown.map((balance) => ({
      ...worthQuery(
        ACTIVE_NETWORK,
        {
          code: balance.asset_code ?? "XLM",
          issuer: balance.asset_issuer,
        },
        decimalToStroops(balance.balance) ?? 0n,
        balance.asset_issuer === undefined || names.has(balance.asset_issuer),
        account.id,
      ),
      enabled:
        hasMarket(ACTIVE_NETWORK) && isPriced(balance) && !labels.isPending,
    })),
  });
  const priced = worths.filter((_, index) => isPriced(shown[index]));
  const hasPrices =
    priced.length > 0 && priced.every((worth) => worth.data !== undefined);
  const isWhole = balances.slice(limit).every((balance) => !isPriced(balance));
  const total = priced.reduce((sum, { data }) => sum + (data ?? 0n), 0n);
  const hasPools = balances.some(
    (balance) => isPool(balance) && !isEmpty(balance),
  );

  return (
    <Panel
      title="Balances"
      hint="The amounts in USDC are what the exchange built into the network pays right now. A token that only trades there counts with what all of it would bring at once, so nobody can make a balance look valuable with one small trade."
      action={
        hasPrices && isWhole && priced.length > 1 ? (
          <span className="text-muted-foreground">
            together {formatWorth(total)}
            {hasPools ? ", without the pools" : null}
          </span>
        ) : null
      }
    >
      <ul className="divide-y divide-border/60">
        {shown.map((balance, index) => (
          <li
            key={
              balance.liquidity_pool_id ??
              `${balance.asset_code}-${balance.asset_issuer}`
            }
            className="flex items-center gap-3 py-3 last:pb-0"
          >
            <Logo balance={balance} />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-baseline justify-between gap-x-4">
                <Name balance={balance} />
                <span className="ms-auto font-mono">
                  {formatDecimalDisplay(balance.balance, 7)}
                </span>
              </p>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-muted-foreground">
                <Origin balance={balance} />
                <span className="ms-auto">
                  {isFrozen(balance) ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Lock className="size-3.5" aria-hidden="true" />
                      frozen by its issuer
                    </span>
                  ) : (
                    <Worth query={worths[index]} />
                  )}
                </span>
              </div>
              {balance.limit === undefined ||
              balance.limit === MAX_AMOUNT ? null : (
                <p className="text-muted-foreground">
                  accepts up to {formatDecimalDisplay(balance.limit)}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
      {balances.length > limit ? (
        <ShowMore onClick={() => setLimit(limit + AT_ONCE)}>
          Show {Math.min(AT_ONCE, balances.length - limit)} more of{" "}
          {balances.length}
        </ShowMore>
      ) : null}
    </Panel>
  );
}
