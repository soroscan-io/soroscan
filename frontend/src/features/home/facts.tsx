import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { Fact, FactList } from "@/components/fact";
import { chainNow } from "@/lib/clock";
import { formatLarge, formatShare } from "@/lib/flow/text";
import { decimalToStroops, formatAmount } from "@/lib/format";
import type { LedgerRecord } from "@/lib/horizon/client";
import { averageCloseSeconds, shareOfRoom, shareOfSuccess } from "@/lib/live";
import { DAY, volumeSince, XLM } from "@/lib/market";
import { destroyedXlmQuery, hasMarket, priceQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import { Paused } from "@/lib/paused";
import { feeStatsQuery } from "@/lib/queries";
import { convert } from "@/lib/rate";
import { callsPerLedger } from "@/lib/rpc/client";

const UNKNOWN = "-";

/** What the price says about all XLM together. */
function MarketFacts({ ledger }: { ledger?: LedgerRecord }) {
  const price = useQuery(priceQuery(ACTIVE_NETWORK, XLM, "week"));
  const destroyed = useQuery(destroyedXlmQuery(ACTIVE_NETWORK));
  const points = price.data?.points ?? [];
  const last = points.at(-1);
  const coins = decimalToStroops(ledger?.total_coins ?? "");
  const waiting = price.isPending || destroyed.isPending || !ledger;
  return (
    <>
      <Fact
        label="XLM traded in 24 hours"
        hint="XLM against USDC on the exchange built into the network. Other exchanges are not in it."
      >
        {price.isPending
          ? undefined
          : price.isError
            ? UNKNOWN
            : `${formatLarge(volumeSince(points, chainNow() - DAY))} USDC`}
      </Fact>
      <Fact
        label="Value of all XLM"
        hint="The price times every XLM there is, also those that Stellar's foundation has not handed out yet."
      >
        {waiting
          ? undefined
          : last === undefined ||
              coins === undefined ||
              destroyed.data === undefined
            ? UNKNOWN
            : `${formatLarge(convert(coins - destroyed.data, last.price))} USDC`}
      </Fact>
    </>
  );
}

/** How the network is doing right now, in numbers. */
export function Facts({
  ledgers,
  className,
}: {
  /** newest first */
  ledgers: LedgerRecord[];
  className?: string;
}) {
  const isPaused = use(Paused);
  const fees = useQuery({
    ...feeStatsQuery(ACTIVE_NETWORK),
    enabled: !isPaused,
  });
  const fee = fees.data?.inclusionFee.p50;
  const seconds = averageCloseSeconds(ledgers.slice(0, 6));
  // a single ledger came from the stream, and the ones before it follow
  const recent = ledgers.length > 1 ? ledgers : undefined;
  const shareText = (share: number | undefined) =>
    share === undefined ? UNKNOWN : formatShare(share);
  const calls = fees.data && callsPerLedger(fees.data);
  return (
    <FactList className={className}>
      <Fact
        label="Typical fee"
        hint="Half of the recent payments and trades cost no more than this for each step. A contract call costs more, because it also pays for computing and storage."
      >
        {fee === undefined
          ? fees.isError
            ? UNKNOWN
            : undefined
          : `${formatAmount(fee)} XLM`}
      </Fact>
      <Fact
        label="New ledger every"
        hint="How long the network currently takes for each ledger, on average."
      >
        {seconds && `${seconds}s`}
      </Fact>
      <Fact
        label="Success rate"
        hint="How many of the transactions of the last five minutes went through. Nearly all that fail are attempts to trade, many of them by bots that race each other."
      >
        {recent && shareText(shareOfSuccess(recent))}
      </Fact>
      <Fact
        label="Network load"
        hint="How full the ledgers of the last five minutes were. Contract calls have room of their own and are not in it. Once they are full, whoever offers a higher fee goes first."
      >
        {calls === undefined
          ? fees.isPending
            ? undefined
            : UNKNOWN
          : recent && shareText(shareOfRoom(recent, calls))}
      </Fact>
      {hasMarket(ACTIVE_NETWORK) ? (
        <MarketFacts ledger={ledgers[0]} />
      ) : (
        <Fact
          label="Protocol"
          hint="The version of the rules the network follows."
        >
          {ledgers[0]?.protocol_version}
        </Fact>
      )}
    </FactList>
  );
}
