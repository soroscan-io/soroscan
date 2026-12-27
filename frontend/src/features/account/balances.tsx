import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { Waves } from "lucide-react";
import { Panel } from "@/components/panel";
import { ShowMore } from "@/components/show-more";
import { UntrustedText } from "@/components/untrusted-text";
import { AssetRow, HoldingRow, Worth } from "@/features/holding";
import { useWorthOf } from "@/features/use-worth-of";
import { sortedBalances } from "@/lib/account";
import { formatWorth } from "@/lib/flow/text";
import {
  decimalToStroops,
  formatDecimalDisplay,
  MAX_AMOUNT,
  truncateMiddle,
} from "@/lib/format";
import type { AccountRecord, BalanceRecord } from "@/lib/horizon/client";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";

const AT_ONCE = 20;

function PoolLogo() {
  return (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
    >
      <Waves className="size-4" />
    </span>
  );
}

function assetOf({ asset_code, asset_issuer }: BalanceRecord) {
  return { code: asset_code ?? "XLM", issuer: asset_issuer };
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

function isPriced(balance: BalanceRecord): boolean {
  return (
    hasMarket(ACTIVE_NETWORK) &&
    !isPool(balance) &&
    !isEmpty(balance) &&
    !isFrozen(balance)
  );
}

/** Everything an account holds, with what the market pays for it. */
export function Balances({ account }: { account: AccountRecord }) {
  const [limit, setLimit] = useState(AT_ONCE);
  const worthOf = useWorthOf(account.id);
  const balances = sortedBalances(account);
  const shown = balances.slice(0, limit);
  const worths = useQueries({
    queries: shown.map((balance) =>
      worthOf(
        assetOf(balance),
        decimalToStroops(balance.balance) ?? 0n,
        isPriced(balance),
      ),
    ),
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
        {shown.map((balance, index) => {
          const { liquidity_pool_id: pool, limit: most } = balance;
          const amount = formatDecimalDisplay(balance.balance, 7);
          const accepts =
            most === undefined || most === MAX_AMOUNT ? null : (
              <p className="text-muted-foreground">
                accepts up to {formatDecimalDisplay(most)}
              </p>
            );
          return isPool(balance) ? (
            <HoldingRow
              key={pool}
              picture={<PoolLogo />}
              name={
                <span className="font-medium">Share of a liquidity pool</span>
              }
              amount={amount}
              origin={
                <UntrustedText
                  value={truncateMiddle(pool ?? "")}
                  className="font-mono"
                />
              }
            >
              {accepts}
            </HoldingRow>
          ) : (
            <AssetRow
              key={`${balance.asset_code}-${balance.asset_issuer}`}
              asset={assetOf(balance)}
              amount={amount}
              worth={
                isPriced(balance) ? <Worth query={worths[index]} /> : undefined
              }
              isFrozen={isFrozen(balance)}
            >
              {accepts}
            </AssetRow>
          );
        })}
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
