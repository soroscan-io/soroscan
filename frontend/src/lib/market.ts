import { decimalToStroops } from "@/lib/format";
import type { AssetRef, CandleRecord, TradeRecord } from "@/lib/horizon/client";
import {
  changeBetween,
  convert,
  inverseOf,
  parseRate,
  through,
  type Rate,
} from "@/lib/rate";

export const XLM: AssetRef = { code: "XLM" };

/** Circle's digital dollar, which prices are given in. */
export const USDC: AssetRef = {
  code: "USDC",
  issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};

const EURC: AssetRef = {
  code: "EURC",
  issuer: "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2",
};
const PYUSD: AssetRef = {
  code: "PYUSD",
  issuer: "GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5",
};
const YXLM: AssetRef = {
  code: "yXLM",
  issuer: "GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55",
};
const AQUA: AssetRef = {
  code: "AQUA",
  issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
};
const SHX: AssetRef = {
  code: "SHX",
  issuer: "GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH",
};

/** Tokens that many people hold, by the address that really issues them. */
export const WELL_KNOWN: AssetRef[] = [
  XLM,
  USDC,
  EURC,
  PYUSD,
  YXLM,
  AQUA,
  SHX,
  {
    code: "yUSDC",
    issuer: "GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF",
  },
  {
    code: "yBTC",
    issuer: "GBUVRNH4RW4VLHP4C5MOF46RRIRZLAVHYGX45MVSTKA2F6TMR7E7L6NW",
  },
  {
    code: "yETH",
    issuer: "GDYQNEF2UWTK4L6HITMT53MZ6F5QWO3Q4UVE6SCGC4OMEQIZQQDERQFD",
  },
];

export interface Listing {
  asset: AssetRef;
  /** what it is traded against the most */
  against: AssetRef;
}

/**
 * Tokens for the start page: more than ten thousand accounts hold each, the
 * website of its issuer lists it, and it is traded every day.
 */
export const POPULAR: Listing[] = [
  { asset: USDC, against: XLM },
  { asset: EURC, against: USDC },
  { asset: PYUSD, against: XLM },
  { asset: YXLM, against: XLM },
  { asset: AQUA, against: XLM },
  { asset: SHX, against: XLM },
];

export function isSameAsset(a: AssetRef, b: AssetRef): boolean {
  return a.code === b.code && a.issuer === b.issuer;
}

/** Whether a token is the one that people mean when they say its code. */
export function isWellKnown(asset: AssetRef): boolean {
  return WELL_KNOWN.some((known) => isSameAsset(known, asset));
}

/**
 * The well known token with these letters. Capitals make another name of
 * them, which hardly anybody who types or reads one notices.
 */
export function wellKnownAs(code: string): AssetRef | undefined {
  const letters = code.toUpperCase();
  return WELL_KNOWN.find((known) => known.code.toUpperCase() === letters);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** How far back a price goes, and how much time each step of it covers. */
export const PRICE_RANGES = {
  day: { label: "24h", words: "24 hours", length: DAY, step: 15 * MINUTE },
  week: { label: "7d", words: "7 days", length: 7 * DAY, step: HOUR },
  month: { label: "30d", words: "30 days", length: 30 * DAY, step: DAY },
  year: { label: "1y", words: "year", length: 365 * DAY, step: 7 * DAY },
};

export type PriceRange = keyof typeof PRICE_RANGES;

/**
 * The period to ask Horizon for, which wants it to begin on a full step, and
 * leaves out the step that is running unless all of it is asked for.
 */
export function periodOf(range: PriceRange, now: number) {
  const { length, step } = PRICE_RANGES[range];
  return {
    start: Math.floor((now - length) / step) * step,
    end: Math.ceil(now / step) * step,
    step,
  };
}

export interface PricePoint {
  /** milliseconds */
  at: number;
  price: Rate;
}

interface TradedPoint extends PricePoint {
  volume: bigint;
}

export interface PriceHistory {
  /** what the prices and the volume are in */
  unit: AssetRef;
  /** oldest first, with a gap where nobody traded */
  points: TradedPoint[];
  /** the asset it was traded against */
  counter: AssetRef;
  trades: number;
  volume: bigint;
}

interface Step extends PricePoint {
  trades: number;
  base: bigint;
  counter: bigint;
}

const PRECISE = 1000n; // stroops; less than that is too coarse to divide

function stepsOf(candles: CandleRecord[]): Step[] {
  return candles.flatMap((candle) => {
    const [base, counter] = [candle.base_volume, candle.counter_volume].map(
      (volume) => decimalToStroops(volume) ?? 0n,
    );
    // the average that was paid: the last trade alone can be one of a few
    // cents, far off from what everybody else paid
    const price =
      base >= PRECISE && counter >= PRECISE
        ? { n: counter, d: base }
        : parseRate(candle.close_r);
    return price === undefined
      ? []
      : [
          {
            at: Number(candle.timestamp),
            price,
            trades: Number(candle.trade_count),
            base,
            counter,
          },
        ];
  });
}

function historyOf(
  steps: Step[],
  counter: AssetRef,
  unit: AssetRef,
): PriceHistory {
  return {
    unit,
    counter,
    points: steps.map(({ at, price, counter: volume }) => ({
      at,
      price,
      volume,
    })),
    trades: steps.reduce((sum, step) => sum + step.trades, 0),
    volume: steps.reduce((sum, step) => sum + step.counter, 0n),
  };
}

/** The same steps with their prices in USDC instead of XLM. */
function inUsdc(steps: Step[], xlm: Step[]): Step[] {
  let next = 0;
  return steps.map((step) => {
    // the last price of XLM up to that moment, or else the first one after
    while (next + 1 < xlm.length && xlm[next + 1].at <= step.at) {
      next += 1;
    }
    const rate = xlm[next].price;
    return {
      ...step,
      price: through(step.price, rate),
      counter: convert(step.counter, rate),
    };
  });
}

/** XLM in USDC. */
export function xlmHistory(candles: CandleRecord[]): PriceHistory {
  return historyOf(stepsOf(candles), USDC, USDC);
}

/** USDC in XLM, because it cannot be priced in itself. */
export function usdcHistory(candles: CandleRecord[]): PriceHistory {
  const steps = stepsOf(candles).map((step) => ({
    ...step,
    price: inverseOf(step.price),
    counter: step.base,
  }));
  return historyOf(steps, XLM, XLM);
}

/** What an asset has to be traded for to have a price here. */
export function pricedIn(asset: AssetRef): string {
  if (isSameAsset(asset, XLM)) {
    return USDC.code;
  }
  return isSameAsset(asset, USDC) ? XLM.code : `${XLM.code} or ${USDC.code}`;
}

/**
 * The price of a token in USDC, from the side it is traded on the most: some
 * only trade against XLM, others only against USDC.
 */
export function tokenHistory({
  inUsdc: direct,
  inXlm,
  xlm,
}: {
  inUsdc: CandleRecord[];
  inXlm: CandleRecord[];
  /** XLM in USDC over the same period */
  xlm: CandleRecord[];
}): PriceHistory {
  const xlmSteps = stepsOf(xlm);
  const viaUsdc = historyOf(stepsOf(direct), USDC, USDC);
  const viaXlm = historyOf(
    xlmSteps.length === 0 ? [] : inUsdc(stepsOf(inXlm), xlmSteps),
    XLM,
    USDC,
  );
  return viaXlm.trades > viaUsdc.trades ? viaXlm : viaUsdc;
}

/** What somebody did to a token, told from the side that took the offer. */
export interface Deal {
  id: string;
  at: string;
  /** undefined when the record names nobody */
  who?: string;
  isPurchase: boolean;
  amount: string;
  /** in the asset it was traded against */
  paid: string;
}

/** A pool only ever answers offers, so the account beside it is the taker. */
export function dealOf(trade: TradeRecord): Deal {
  const { base_account: base, counter_account: counter } = trade;
  const isPurchase =
    base === undefined ||
    (counter !== undefined && trade.base_is_seller === true);
  return {
    id: trade.id,
    at: trade.ledger_close_time,
    who: isPurchase ? counter : base,
    isPurchase,
    amount: trade.base_amount,
    paid: trade.counter_amount,
  };
}

/** The ledger in the id Horizon gives to everything inside of one. */
export function ledgerOfTrade(id: string): string | undefined {
  const [toid] = id.split("-");
  return /^\d+$/.test(toid) ? String(BigInt(toid) >> 32n) : undefined;
}

/** What was traded since a moment, to the nearest step. */
export function volumeSince(
  points: PriceHistory["points"],
  since: number,
): bigint {
  return points.reduce(
    (sum, { at, volume }) => (at >= since ? sum + volume : sum),
    0n,
  );
}

/** How far the price moved since a moment, in hundredths of a percent. */
export function changeSince(
  points: PricePoint[],
  since: number,
): bigint | undefined {
  const last = points.at(-1);
  const before = points.findLast(({ at }) => at <= since);
  return last && before && changeBetween(before.price, last.price);
}
