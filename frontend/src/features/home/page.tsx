import { useState } from "react";
import { NotLoaded } from "@/components/explanation";
import { SearchBox } from "@/components/search-box";
import { BusiestContracts } from "@/features/home/busiest-contracts";
import { Facts } from "@/features/home/facts";
import { LatestLedgers } from "@/features/home/latest-ledgers";
import { StartingPoints } from "@/features/home/starting-points";
import { Tokens } from "@/features/home/tokens";
import { LedgerTrack, XlmTrack } from "@/features/home/tracks";
import { WhatHappens } from "@/features/home/what-happens";
import { indexerAvailable } from "@/lib/indexer/client";
import { useLatestLedgers } from "@/lib/live";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK, DEFAULT_NETWORK, NETWORKS } from "@/lib/network";
import { HOME_TEXTS } from "@/lib/page-texts";
import { Paused } from "@/lib/paused";
import { useSeo } from "@/lib/seo";

const LEDGERS = 60; // about five minutes, for the numbers that are averages

function Welcome() {
  const isMain = ACTIVE_NETWORK === DEFAULT_NETWORK;
  const place = isMain ? "Stellar" : NETWORKS[ACTIVE_NETWORK].label;
  return (
    <section className="flex flex-col justify-between gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-medium tracking-tight text-balance sm:text-5xl">
          See what's happening on {place}
        </h1>
        <p className="text-pretty text-muted-foreground">
          A free Stellar {isMain ? "block" : ACTIVE_NETWORK} explorer. Look up
          any account, transaction, token or smart contract.
        </p>
      </div>
      <SearchBox className="w-full" />
      <StartingPoints />
    </section>
  );
}

/**
 * Two columns whose parts come in another order on a phone, where the live
 * numbers go first and the lists last.
 */
export function HomePage() {
  useSeo(HOME_TEXTS[ACTIVE_NETWORK]);
  const [isPaused, setPaused] = useState(false);
  const feed = useLatestLedgers(ACTIVE_NETWORK, LEDGERS, isPaused);
  const { ledgers, error } = feed;
  const isTraded = hasMarket(ACTIVE_NETWORK);
  return (
    <Paused value={isPaused}>
      <main className="mx-auto grid w-full max-w-7xl gap-x-12 gap-y-10 px-4 py-8 *:min-w-0 sm:px-6 sm:py-12 lg:grid-cols-[minmax(0,1fr)_21rem] lg:grid-rows-[auto_auto_auto_1fr] lg:px-8 lg:*:col-start-1">
        <Welcome />
        {ledgers.length === 0 && error !== null ? (
          <NotLoaded
            what="the latest ledgers"
            about="the network"
            query={feed}
          />
        ) : (
          <>
            <section
              aria-label="Right now"
              className="grid gap-x-12 gap-y-10 md:auto-cols-fr md:grid-flow-col"
            >
              {isTraded ? <XlmTrack /> : null}
              <LedgerTrack
                ledgers={ledgers}
                isCutOff={error !== null}
                onPause={() => setPaused(!isPaused)}
              />
            </section>
            <Facts
              ledgers={ledgers}
              className="content-start lg:col-start-2! lg:row-start-1"
            />
            {isTraded ? <Tokens /> : null}
            <WhatHappens ledgers={ledgers} />
            <aside className="flex flex-col gap-10 lg:col-start-2! lg:row-span-3 lg:row-start-2">
              <LatestLedgers ledgers={ledgers} />
              {indexerAvailable(ACTIVE_NETWORK) ? <BusiestContracts /> : null}
            </aside>
          </>
        )}
      </main>
    </Paused>
  );
}
