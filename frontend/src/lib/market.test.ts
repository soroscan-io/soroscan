import { StrKey } from "@stellar/stellar-sdk/base";
import { expect, test } from "vitest";
import type { CandleRecord, TradeRecord } from "@/lib/horizon/client";
import {
  changeSince,
  DAY,
  dealOf,
  isSameAsset,
  ledgerOfTrade,
  periodOf,
  POPULAR,
  PRICE_RANGES,
  tokenHistory,
  USDC,
  usdcHistory,
  volumeSince,
  WELL_KNOWN,
  XLM,
  wellKnownAs,
  xlmHistory,
} from "./market";
import { formatRate } from "./rate";

const HOUR = 3_600_000;

// volumes too small to divide, so the price of the last trade counts
function candle(
  at: number,
  close: [number, number],
  trades = 1,
  volumes: [string, string] = ["0.0000100", "0.0000010"],
): CandleRecord {
  return {
    timestamp: String(at),
    trade_count: String(trades),
    base_volume: volumes[0],
    counter_volume: volumes[1],
    close_r: { n: String(close[0]), d: String(close[1]) },
  };
}

const prices = (points: Array<{ price: { n: bigint; d: bigint } }>) =>
  points.map(({ price }) => formatRate(price));

test("asks for full steps, up to the end of the one that is running", () => {
  const now = Date.UTC(2026, 11, 26, 10, 47, 12);
  const { start, end, step } = periodOf("week", now);
  expect(step).toBe(PRICE_RANGES.week.step);
  expect(start % step).toBe(0);
  expect(end).toBe(Date.UTC(2026, 11, 26, 11));
  expect(now - start).toBeGreaterThanOrEqual(7 * DAY);
  expect(now - start).toBeLessThan(7 * DAY + step);
});

test("prices XLM in USDC and USDC in XLM", () => {
  const candles = [
    candle(0, [1, 10], 3, ["100.0000000", "10.0000000"]),
    candle(HOUR, [1, 8], 2, ["80.0000000", "10.0000000"]),
  ];
  const xlm = xlmHistory(candles);
  expect(xlm.unit).toBe(USDC);
  expect(prices(xlm.points)).toEqual(["0.1", "0.125"]);
  expect(xlm.trades).toBe(5);
  expect(xlm.volume).toBe(200_000_000n);

  const usdc = usdcHistory(candles);
  expect(usdc.unit).toBe(XLM);
  expect(prices(usdc.points)).toEqual(["10", "8"]);
  expect(usdc.volume).toBe(1_800_000_000n);
});

test("one stray trade does not move the price everybody else paid", () => {
  const stray = candle(0, [9, 1], 500, ["100.0000000", "10.0000000"]);
  expect(prices(xlmHistory([stray]).points)).toEqual(["0.1"]);
  expect(prices(usdcHistory([stray]).points)).toEqual(["10"]);
});

test("a token traded for XLM is priced in USDC with the rate of that moment", () => {
  const history = tokenHistory({
    inUsdc: [],
    inXlm: [
      candle(0, [1, 100], 4, ["1000.0000000", "10.0000000"]),
      candle(2 * HOUR, [1, 50], 1, ["1000.0000000", "20.0000000"]),
    ],
    xlm: [candle(0, [1, 10]), candle(HOUR, [1, 5]), candle(3 * HOUR, [1, 1])],
  });
  expect(history.counter).toBe(XLM);
  expect(history.unit).toBe(USDC);
  // 0.01 XLM at 0.1, then 0.02 XLM at the 0.2 of the hour before
  expect(prices(history.points)).toEqual(["0.001", "0.004"]);
  // 10 XLM at 0.1 and 20 XLM at 0.2
  expect(history.volume).toBe(50_000_000n);
  expect(history.trades).toBe(5);
});

test("a token is priced on the side it is traded on the most", () => {
  const both = {
    inUsdc: [candle(0, [3, 1], 9)],
    inXlm: [candle(0, [40, 1], 8)],
    xlm: [candle(0, [1, 10])],
  };
  expect(prices(tokenHistory(both).points)).toEqual(["3"]);
  expect(
    prices(tokenHistory({ ...both, inUsdc: [candle(0, [3, 1], 7)] }).points),
  ).toEqual(["4"]);
});

test("without a price for XLM only trades against USDC count", () => {
  const history = tokenHistory({
    inUsdc: [],
    inXlm: [candle(0, [1, 1], 5)],
    xlm: [],
  });
  expect(history.points).toEqual([]);
  expect(history.trades).toBe(0);
});

test("a step with a broken price is left out", () => {
  expect(
    xlmHistory([candle(0, [1, 0]), candle(1, [1, 2])]).points,
  ).toHaveLength(1);
});

test("measures a change from the last price before a moment", () => {
  const { points } = xlmHistory([
    candle(0, [100, 1]),
    candle(HOUR, [110, 1]),
    candle(5 * HOUR, [121, 1]),
  ]);
  expect(changeSince(points, 2 * HOUR)).toBe(1000n);
  expect(changeSince(points, HOUR)).toBe(1000n);
  // nobody traded since, so nothing moved
  expect(changeSince(points, 9 * HOUR)).toBe(0n);
  expect(changeSince(points, -1)).toBeUndefined();
  expect(changeSince([], 0)).toBeUndefined();
});

test("adds up what was traded since a moment", () => {
  const { points } = xlmHistory([
    candle(0, [1, 10], 3, ["100.0000000", "10.0000000"]),
    candle(HOUR, [1, 8], 2, ["80.0000000", "10.0000000"]),
    candle(5 * HOUR, [1, 8], 2, ["8.0000000", "1.0000000"]),
  ]);
  expect(volumeSince(points, 0)).toBe(210_000_000n);
  expect(volumeSince(points, HOUR)).toBe(110_000_000n);
  expect(volumeSince(points, 6 * HOUR)).toBe(0n);
});

test("what a token was traded for is in the unit of its price", () => {
  const { points } = tokenHistory({
    inUsdc: [],
    inXlm: [candle(0, [1, 100], 4, ["1000.0000000", "10.0000000"])],
    xlm: [candle(0, [1, 10])],
  });
  // 10 XLM at 0.1 USDC
  expect(volumeSince(points, 0)).toBe(10_000_000n);
});

test("every token the site names has an issuer that can exist, once", () => {
  const listed = [...WELL_KNOWN, ...POPULAR.map(({ asset }) => asset)];
  for (const { issuer } of listed.slice(1)) {
    expect(StrKey.isValidEd25519PublicKey(issuer ?? "")).toBe(true);
  }
  for (const list of [WELL_KNOWN, POPULAR.map(({ asset }) => asset)]) {
    for (const asset of list) {
      expect(list.filter((other) => isSameAsset(other, asset))).toHaveLength(1);
    }
  }
});

function trade(overrides: Partial<TradeRecord>): TradeRecord {
  return {
    id: "284321251537764353-0",
    ledger_close_time: "2026-12-26T12:00:00Z",
    base_account: "GSELLS",
    base_amount: "10.0000000",
    counter_account: "GBUYS",
    counter_amount: "1.0000000",
    ...overrides,
  };
}

test("a trade is told from the side of whoever took the offer", () => {
  expect(dealOf(trade({ base_is_seller: true }))).toMatchObject({
    who: "GBUYS",
    isPurchase: true,
    amount: "10.0000000",
    paid: "1.0000000",
  });
  expect(dealOf(trade({ base_is_seller: false }))).toMatchObject({
    who: "GSELLS",
    isPurchase: false,
  });
});

test("against a pool the account is the one that took the offer", () => {
  // a pool has no account, so its side of the record is empty
  expect(
    dealOf(trade({ base_account: undefined, base_is_seller: false })),
  ).toMatchObject({ who: "GBUYS", isPurchase: true });
  expect(
    dealOf(trade({ counter_account: undefined, base_is_seller: true })),
  ).toMatchObject({ who: "GSELLS", isPurchase: false });
});

test("the id of a trade holds the ledger it happened in", () => {
  expect(ledgerOfTrade("284321251537764353-0")).toBe("66198700");
  expect(ledgerOfTrade("now-1")).toBeUndefined();
});

test("a well known token is recognized by its letters alone", () => {
  expect(wellKnownAs("USDC")).toBe(USDC);
  expect(wellKnownAs("usdc")).toBe(USDC);
  expect(wellKnownAs("YXLM")?.code).toBe("yXLM");
  expect(wellKnownAs("USDX")).toBeUndefined();
});
