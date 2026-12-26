import { joinTrades } from "@/lib/flow/parties";
import { decodeSteps, encodeSteps, START, type Step } from "@/lib/flow/trail";
import { transfersOf } from "@/lib/flow/transfers";
import type { OperationRecord } from "@/lib/horizon/client";

/** What the money flow shows, all of it kept in the url so a link carries it. */
export interface TrailState {
  /** undefined until the reader picks one; the account's own habit decides */
  asset?: string;
  /** leaves out payments from this operation on, so a trail stays as it was */
  until?: string;
  /** how many pages of the account's own payments to read */
  pages: number;
  steps: Step[];
}

export const MAX_PAGES = 20;

const ASSET = /^(?:XLM|[A-Za-z0-9]{1,12}-G[A-Z2-7]{55})$/;
const OPERATION = /^\d{1,19}$/;
const PAGES = /^\d{1,2}$/;

/** Reads the state from a url; parts that make no sense read as not there. */
export function readTrail(params: URLSearchParams): TrailState {
  const read = (name: string, pattern: RegExp) => {
    const value = params.get(name) ?? "";
    return pattern.test(value) ? value : undefined;
  };
  const asset = read("asset", ASSET);
  return {
    asset,
    until: read("until", OPERATION),
    pages: Math.min(Math.max(Number(read("pages", PAGES)) || 1, 1), MAX_PAGES),
    steps: decodeSteps(params.get("trail") ?? "", asset ?? "XLM"),
  };
}

/** The same url with another state in it; its other parameters stay. */
export function writeTrail(
  params: URLSearchParams,
  { asset, until, pages, steps }: TrailState,
): URLSearchParams {
  const next = new URLSearchParams(params);
  const values = {
    asset,
    until,
    pages: pages > 1 ? String(pages) : undefined,
    trail: steps.length > 0 ? encodeSteps(steps, asset ?? "XLM") : undefined,
  };
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) {
      next.delete(name);
    } else {
      next.set(name, value);
    }
  }
  return next;
}

/**
 * The page that goes on where one payment ended: its sender, with the
 * account it paid already open. Only accounts have such a page.
 */
export function followPath(record: OperationRecord): string | undefined {
  const [payment] = joinTrades(transfersOf(record), record.source_account);
  if (payment === undefined || payment.from.startsWith("C")) {
    return undefined;
  }
  const { from, to, id, sent, received } = payment;
  const params = writeTrail(new URLSearchParams({ tab: "flow" }), {
    asset: sent.asset,
    until: String(BigInt(id) + 1n),
    pages: 1,
    steps: [
      {
        address: to,
        side: "out",
        parent: START,
        since: id,
        asset: received.asset,
      },
    ],
  });
  return `/account/${from}?${params}`;
}
