import { expect, test } from "vitest";
import type { ContractActivity } from "@/lib/indexer/client";
import { isBehind, shareOfCalls, without } from "./contract-activity";

const FARMS = new Set(["FARM", "TRACTOR", "BARN"]);

const entry = (
  contract: string,
  steps: number[],
  callsBefore: number,
  firstCalledAt?: string,
) => ({
  contract,
  functionName: "work",
  calls: steps.reduce((sum, calls) => sum + calls),
  callsBefore,
  firstCalledAt,
  steps,
});

const AT = "2026-12-26T09:14:08Z";
const FARM = entry("FARM", [600, 200], 500);
const TRACTOR = { ...entry("TRACTOR", [0, 100], 0, AT), firstCalledAt: AT };
const SWAP = entry("SWAP", [30, 20], 80);
const PRICES = entry("PRICES", [10, 15], 5);
const BARN = entry("BARN", [0, 0], 40);

// 25 more calls came from contracts that no list names
const ACTIVITY: ContractActivity = {
  period: "day",
  from: "2026-12-25T19:00:00Z",
  to: "2026-12-26T19:00:00Z",
  stepSeconds: 43_200,
  calls: 1000,
  callsBefore: 640,
  contracts: 6,
  newContracts: 2,
  steps: [650, 350],
  busiest: [FARM, TRACTOR, SWAP, PRICES],
  rising: [FARM, PRICES],
  newcomers: [TRACTOR],
  falling: [BARN, SWAP],
};

test("says how much of all calls some contracts got", () => {
  expect(shareOfCalls(ACTIVITY, FARMS)).toBe(0.9);
  expect(shareOfCalls(ACTIVITY, new Set(["SWAP"]))).toBe(0.05);
});

test("contracts that nobody calls any more have a share of nothing", () => {
  expect(shareOfCalls(ACTIVITY, new Set(["BARN"]))).toBe(0);
});

test("there is no share of contracts that no list names", () => {
  expect(shareOfCalls(ACTIVITY, new Set(["ELSEWHERE"]))).toBeUndefined();
});

test("without some contracts, everything is counted anew", () => {
  expect(without(ACTIVITY, FARMS)).toEqual({
    ...ACTIVITY,
    calls: 100,
    callsBefore: 100,
    contracts: 4,
    newContracts: 1,
    steps: [50, 50],
    busiest: [SWAP, PRICES],
    rising: [PRICES],
    newcomers: [],
    falling: [SWAP],
  });
});

test("a contract that only one of the lists names is left out as well", () => {
  const { calls, contracts, rising } = without(
    { ...ACTIVITY, busiest: [TRACTOR, SWAP, PRICES], newcomers: [] },
    FARMS,
  );
  expect({ calls, contracts, rising }).toEqual({
    calls: 100,
    contracts: 4,
    rising: [PRICES],
  });
});

test("what was before stays unknown", () => {
  const unknown = { ...ACTIVITY, callsBefore: undefined };
  expect(without(unknown, FARMS).callsBefore).toBeUndefined();
});

test("counts are late two hours after they should have moved on", () => {
  const minute = 60_000;
  const upTo = Date.parse(ACTIVITY.to);
  expect(isBehind(ACTIVITY, upTo + 180 * minute)).toBe(false);
  expect(isBehind(ACTIVITY, upTo + 181 * minute)).toBe(true);

  // the longer periods move on once a day
  const week: ContractActivity = { ...ACTIVITY, period: "week" };
  expect(isBehind(week, upTo + 26 * 60 * minute)).toBe(false);
  expect(isBehind(week, upTo + (26 * 60 + 1) * minute)).toBe(true);
});
