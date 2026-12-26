import { useEffect, useState } from "react";
import {
  fetchLatestLedgers,
  isLedger,
  type LedgerRecord,
} from "@/lib/horizon/client";
import { NETWORKS, type NetworkId } from "@/lib/network";

/** All these ledgers once, the newest first, and no more than the cap. */
export function mergeLedgers(
  known: LedgerRecord[],
  incoming: LedgerRecord[],
  cap: number,
): LedgerRecord[] {
  const bySequence = new Map(
    [...known, ...incoming].map((ledger) => [ledger.sequence, ledger]),
  );
  return [...bySequence.values()]
    .toSorted((a, b) => b.sequence - a.sequence)
    .slice(0, cap);
}

interface Step {
  seconds: number;
  /** what the later one of the two holds */
  transactions: number;
}

/**
 * From each ledger to the next, given newest first. Two that do not follow
 * each other are no step: what happened between them is not known.
 */
function stepsOf(ledgers: LedgerRecord[]): Step[] {
  return ledgers.flatMap((ledger, index) => {
    const before = ledgers[index + 1];
    if (before === undefined || before.sequence !== ledger.sequence - 1) {
      return [];
    }
    return {
      seconds:
        (Date.parse(ledger.closed_at) - Date.parse(before.closed_at)) / 1000,
      transactions:
        ledger.successful_transaction_count + ledger.failed_transaction_count,
    };
  });
}

function sum(numbers: number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}

/** How long a ledger takes on average, to a tenth of a second. */
export function averageCloseSeconds(
  ledgers: LedgerRecord[],
): number | undefined {
  const steps = stepsOf(ledgers);
  const seconds = sum(steps.map((step) => step.seconds));
  return steps.length === 0
    ? undefined
    : Math.round((seconds / steps.length) * 10) / 10;
}

/** How busy the network is over the given ledgers, for example 85.2 a second. */
export function transactionRate(
  ledgers: LedgerRecord[],
): { count: string; per: "second" | "minute" } | undefined {
  const steps = stepsOf(ledgers);
  const seconds = sum(steps.map((step) => step.seconds));
  if (seconds <= 0) {
    return undefined;
  }
  const rate = sum(steps.map((step) => step.transactions)) / seconds;
  return rate < 1
    ? { count: (rate * 60).toFixed(1), per: "minute" }
    : { count: rate.toFixed(1), per: "second" };
}

/** What part of the transactions in these ledgers went through, from 0 to 1. */
export function shareOfSuccess(ledgers: LedgerRecord[]): number | undefined {
  const passed = sum(ledgers.map((l) => l.successful_transaction_count));
  const failed = sum(ledgers.map((l) => l.failed_transaction_count));
  return passed + failed === 0 ? undefined : passed / (passed + failed);
}

/**
 * How full these ledgers were, from 0 to 1. Contract calls have room of their
 * own, but Horizon counts them along with everything else.
 */
export function shareOfRoom(
  ledgers: LedgerRecord[],
  callsPerLedger: number,
): number | undefined {
  const room = sum(ledgers.map((l) => l.max_tx_set_size ?? 0));
  const taken = sum(ledgers.map(sizeOf)) - callsPerLedger * ledgers.length;
  return room === 0 ? undefined : Math.min(1, Math.max(0, taken) / room);
}

/** Every step that was submitted, also those of failed transactions. */
function sizeOf(ledger: LedgerRecord): number {
  return ledger.tx_set_operation_count ?? ledger.operation_count;
}

const RECENT = 6;
// how many operations are worth a look, and how many two requests bring
const FEW = 8;
const FAST = 400;

/**
 * The ledger that says most about what goes on right now, given newest first:
 * the busiest of the latest ones that still load fast. None on a network
 * where hardly anything happens. The newest itself is left out: the providers
 * behind one address do not all have it yet.
 */
export function mostTellingOf(ledgers: LedgerRecord[]): number | undefined {
  const recent = ledgers
    .slice(1, 1 + RECENT)
    .filter((ledger) => sizeOf(ledger) >= FEW)
    .toSorted((a, b) => sizeOf(b) - sizeOf(a));
  const best = recent.find((ledger) => sizeOf(ledger) <= FAST) ?? recent.at(-1);
  return best?.sequence;
}

export interface LedgerFeed {
  /** newest first */
  ledgers: LedgerRecord[];
  /** why nothing came in at the last attempt */
  error: Error | null;
  refetch: () => void;
}

const CHECK_MS = 15_000; // three ledgers should have come in by then
const MOST_STREAM_ERRORS = 4;

/**
 * The newest ledgers, newest first, kept up to date: a page of them, then
 * each new one from Horizon's stream. Whenever the stream breaks, falls
 * silent or skips one, the page is read again, which goes through all
 * providers. Nothing is asked for while paused or while the tab is hidden.
 */
export function useLatestLedgers(
  network: NetworkId,
  cap: number,
  isPaused: boolean,
): LedgerFeed {
  const [ledgers, setLedgers] = useState<LedgerRecord[]>([]);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (isPaused) {
      return;
    }
    const url = `${NETWORKS[network].horizonUrls[0]}/ledgers?cursor=now`;

    function follow(): () => void {
      const controller = new AbortController();
      let source: EventSource | undefined;
      let errors = 0;
      let newest = 0;
      let lastAt = Date.now();
      let isReading = false;

      function take(incoming: LedgerRecord[]) {
        lastAt = Date.now();
        newest = Math.max(newest, ...incoming.map(({ sequence }) => sequence));
        setLedgers((known) => mergeLedgers(known, incoming, cap));
        setError(null);
      }

      async function read() {
        if (isReading) {
          return;
        }
        isReading = true;
        try {
          const page = await fetchLatestLedgers(
            network,
            cap,
            controller.signal,
          );
          take(page._embedded.records);
        } catch (cause) {
          if (!controller.signal.aborted) {
            setError(cause instanceof Error ? cause : new Error("no answer"));
          }
        } finally {
          isReading = false;
        }
      }

      function listen() {
        source?.close();
        errors = 0;
        const stream = new EventSource(url);
        source = stream;
        stream.onopen = () => {
          errors = 0;
        };
        stream.onmessage = ({ data }: MessageEvent<string>) => {
          const ledger: unknown = JSON.parse(data);
          if (!isLedger(ledger)) {
            return;
          }
          if (ledger.sequence > newest + 1) {
            void read();
          }
          take([ledger]);
        };
        // the browser connects again by itself after most errors
        stream.onerror = () => {
          errors += 1;
          if (errors >= MOST_STREAM_ERRORS) {
            stream.close();
          }
        };
      }

      void read();
      listen();
      const timer = window.setInterval(() => {
        const isClosed = source?.readyState === EventSource.CLOSED;
        if (isClosed || Date.now() - lastAt > CHECK_MS) {
          void read();
          listen();
        }
      }, CHECK_MS);
      return () => {
        controller.abort();
        source?.close();
        window.clearInterval(timer);
      };
    }

    let stop = document.hidden ? undefined : follow();
    function onVisibility() {
      stop?.();
      stop = document.hidden ? undefined : follow();
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop?.();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [network, cap, isPaused, attempt]);

  return {
    ledgers,
    error,
    refetch: () => setAttempt((count) => count + 1),
  };
}
