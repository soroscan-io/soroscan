import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "@/lib/failover";
import { USDC, XLM } from "./market";
import { destroyedXlmQuery, priceQuery, worthQuery } from "./market-queries";
import { formatRate } from "./rate";

const TOKEN = {
  code: "AQUA",
  issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
};

let markets: Record<string, Array<[number, number]>>;
let asked: string[];

beforeEach(() => {
  resetFailoverState();
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const { pathname, searchParams } = new URL(String(input));
      if (pathname.startsWith("/accounts/")) {
        return Response.json({
          account_id: pathname.split("/")[2],
          sequence: "1",
          subentry_count: 0,
          signers: [],
          thresholds: {},
          balances: [{ asset_type: "native", balance: "55442115388.1500000" }],
        });
      }
      const market = ["base", "counter"]
        .map((side) => searchParams.get(`${side}_asset_code`) ?? "XLM")
        .join("/");
      asked.push(market);
      const records = (markets[market] ?? []).map(([n, d], index) => ({
        timestamp: String(index * 3_600_000),
        trade_count: "1",
        base_volume: "0.0000001",
        counter_volume: "0.0000001",
        close_r: { n: String(n), d: String(d) },
      }));
      return Response.json({ _embedded: { records } });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const lastPrice = async (...args: Parameters<typeof priceQuery>) => {
  const { points, unit } = await new QueryClient().fetchQuery(
    priceQuery(...args),
  );
  return `${formatRate(points.at(-1)!.price)} ${unit.code}`;
};

test("finds out by itself where a token is traded the most", async () => {
  markets = {
    "XLM/USDC": [[1, 10]],
    "AQUA/USDC": [[1, 1000]],
    "AQUA/XLM": [
      [1, 200],
      [1, 100],
    ],
  };
  expect(await lastPrice("mainnet", TOKEN, "week")).toBe("0.001 USDC");
  expect(asked.toSorted()).toEqual(["AQUA/USDC", "AQUA/XLM", "XLM/USDC"]);
});

test("reads only the market that is known to be the largest", async () => {
  markets = { "XLM/USDC": [[1, 10]], "AQUA/XLM": [[1, 50]] };
  expect(await lastPrice("mainnet", TOKEN, "week", XLM)).toBe("0.002 USDC");
  expect(asked.toSorted()).toEqual(["AQUA/XLM", "XLM/USDC"]);

  asked = [];
  markets = { "XLM/USDC": [[1, 10]], "AQUA/USDC": [[1, 500]] };
  expect(await lastPrice("mainnet", TOKEN, "week", USDC)).toBe("0.002 USDC");
  expect(asked.toSorted()).toEqual(["AQUA/USDC", "XLM/USDC"]);
});

test("many prices share the one of XLM", async () => {
  markets = { "XLM/USDC": [[1, 10]], "AQUA/XLM": [[1, 50]] };
  const client = new QueryClient();
  await Promise.all([
    client.fetchQuery(priceQuery("mainnet", XLM, "week")),
    client.fetchQuery(priceQuery("mainnet", USDC, "week")),
    client.fetchQuery(priceQuery("mainnet", TOKEN, "week", XLM)),
  ]);
  expect(asked.toSorted()).toEqual(["AQUA/XLM", "XLM/USDC"]);
});

test("counts what was destroyed only where it was destroyed", async () => {
  const client = new QueryClient();
  await expect(client.fetchQuery(destroyedXlmQuery("mainnet"))).resolves.toBe(
    554_421_153_881_500_000n,
  );
  await expect(client.fetchQuery(destroyedXlmQuery("testnet"))).resolves.toBe(
    0n,
  );
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
});

test("a known token is worth its price, down to the smallest amount", async () => {
  const sold: string[] = [];
  // one unit brings 50,000 USDC, for an amount no market would notice
  vi.stubGlobal("fetch", async (input: unknown) => {
    const amount = new URL(String(input)).searchParams.get("source_amount")!;
    sold.push(amount);
    return Response.json({
      _embedded: {
        records: [
          {
            source_amount: amount,
            destination_amount: (Number(amount) * 50_000).toFixed(7),
            path: [],
          },
        ],
      },
    });
  });
  const worthOf = (stroops: bigint, isKnown = true) =>
    new QueryClient().fetchQuery(
      worthQuery("mainnet", TOKEN, stroops, isKnown, "a holder"),
    );

  // 0.0000999, which is less than a thousand of the smallest parts
  await expect(worthOf(999n)).resolves.toBe(49_950_000n);
  await expect(worthOf(1_999n)).resolves.toBe(99_950_000n);
  await expect(worthOf(0n)).resolves.toBe(0n);
  // of a large amount only a small part is offered
  await expect(worthOf(50_000_000_000n)).resolves.toBe(2_500_000_000_000_000n);
  expect(sold).toEqual(["0.0000999", "0.0001999", "5"]);

  sold.length = 0;
  await worthOf(50_000_000_000n, false);
  expect(sold).toEqual(["5000"]);
});

const USDC_MAKER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const EURC_MAKER = "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2";

test.each([
  ["USDC of its own making", TOKEN, [], USDC_MAKER, null],
  ["another token of its own", TOKEN, [EURC_MAKER], EURC_MAKER, null],
  ["a token of somebody else", TOKEN, [EURC_MAKER], USDC_MAKER, 10_000_000n],
  // everybody buys XLM, so the maker of USDC is not its only buyer
  ["USDC for its XLM", { code: "XLM" }, [], USDC_MAKER, 10_000_000n],
])(
  "an account that pays with %s",
  async (_, asset, makers, holder, expected) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        _embedded: {
          records: [
            {
              destination_amount: "1.0000000",
              path: makers.map((asset_issuer) => ({ asset_issuer })),
            },
          ],
        },
      }),
    );
    for (const isWellKnown of [false, true]) {
      await expect(
        new QueryClient().fetchQuery(
          worthQuery("mainnet", asset, 1n, isWellKnown, holder),
        ),
      ).resolves.toBe(expected);
    }
  },
);
