import { expect, test } from "vitest";
import type { KnownName } from "@/lib/labels";
import type { Party } from "./parties";
import {
  decodeSteps,
  dropSteps,
  encodeSteps,
  endOf,
  followLargest,
  openStep,
  pathTo,
  START,
  type Reached,
  type Step,
} from "./trail";

const address = (letter: string) => "G" + letter.repeat(55);
const [A, B, C, D] = ["A", "B", "C", "D"].map(address);
const CONTRACT = "C" + "A".repeat(55);
const USDC = `USDC-${address("U")}`;
const ORIGIN = { address: A, asset: "XLM" };
const EXCHANGE = {
  name: "Kraken",
  kind: "exchange",
  source: "https://kraken.example",
};

function party(to: string, ids: string[], asset = "XLM", share = 0.5): Party {
  return {
    address: to,
    asset,
    total: 5n,
    otherTotal: 5n,
    share,
    transfers: ids.map((id) => ({
      id,
      txHash: "",
      at: "",
      from: A,
      to,
      sent: { asset: "XLM", stroops: 5n },
      received: { asset, stroops: 5n },
    })),
  };
}

const step = (to: string, parent = START, more: Partial<Step> = {}): Step => ({
  address: to,
  side: "out",
  parent,
  since: "7",
  asset: "XLM",
  ...more,
});

test("the next hop starts when the money first arrived, looking back when it last left", () => {
  // ids are compared as numbers: as text "9" would come after "10"
  const several = party(B, ["10", "9", "11"], USDC);
  expect(openStep([], START, "out", several)).toEqual([
    step(B, START, { since: "9", asset: USDC }),
  ]);
  expect(openStep([], START, "in", several)[0].since).toBe("11");
});

test("dropping a step drops what was reached through it, and nothing else", () => {
  const steps = [step(B), step(C, 0), step(D), step(A, 1), step(B, 2)];
  expect(dropSteps(steps, (_, i) => i === 0)).toEqual([step(D), step(B, 0)]);
  expect(dropSteps(steps, (_, i) => i === 1)).toEqual([
    step(B),
    step(D),
    step(B, 1),
  ]);
  expect(dropSteps(steps, ({ side }) => side === "out")).toEqual([]);
  expect(pathTo(steps, 3, ORIGIN).map((place) => place.address)).toEqual([
    A,
    C,
    B,
    A,
  ]);
});

test("a link carries the whole trail", () => {
  const steps = [
    step(B, START, { since: "284302388041949185" }),
    step(C, 0, { asset: USDC }),
    step(D, 1, { asset: USDC }),
    step(CONTRACT, START, { side: "in" }),
  ];
  const text = encodeSteps(steps, "XLM");
  expect(decodeSteps(text, "XLM")).toEqual(steps);
  expect(encodeURIComponent(text)).toBe(text);
  expect(text.split(USDC)).toHaveLength(2);
});

test.each([
  ["", "nothing"],
  ["nonsense", "no step"],
  [`1o${B}7`, "a step that hangs on itself"],
  [`0o${B}7.1i${C}7`, "a change of direction"],
  [`0o${B}7.9o${C}7`, "a parent that does not exist"],
  [`0oG${"1".repeat(55)}7`, "no address"],
])("%j reads as no trail: %s", (text) => {
  expect(decodeSteps(text, "XLM")).toEqual([]);
});

test("a trail ends where money cannot be followed", () => {
  const endAfter = (steps: Step[], known?: KnownName) =>
    endOf(steps, steps.length - 1, ORIGIN, known);

  expect(endAfter([step(B)])).toBeUndefined();
  expect(endAfter([step(B)], { ...EXCHANGE, kind: "service" })).toBeUndefined();
  expect(endAfter([step(B)], EXCHANGE)).toBe("exchange");
  expect(endAfter([step(B), step(A, 0)])).toBe("loop");
  expect(endAfter([step(B), step(C, 0), step(B, 1)])).toBe("loop");
  expect(endAfter([step(CONTRACT)])).toBe("contract");
  expect(endAfter([step(address("U"), START, { asset: USDC })])).toBe("issuer");
});

test("an account that traded its own money is no end", () => {
  const steps = [step(B), step(B, 0, { asset: USDC })];
  expect(endOf(steps, 1, ORIGIN)).toBeUndefined();
  expect(endOf(steps, 1, ORIGIN, EXCHANGE)).toBeUndefined();
});

/** The trail after every hop, with money going where `reached` says. */
async function follow(
  reached: (address: string) => Party[],
  { names = new Map(), isBusy = false }: Partial<Reached> = {},
  steps: Step[] = [],
) {
  const trails: Step[][] = [];
  const reach = async (trail: Step[], index: number) => ({
    parties: reached(trail[index]?.address ?? A),
    names,
    isBusy: isBusy && index !== START,
  });
  for await (const trail of followLargest(steps, ORIGIN, "out", reach)) {
    trails.push(trail);
  }
  return trails;
}

const visited = (trail: Step[]) => trail.map((s) => s.address);

test("following the largest amounts shows every hop, and the end itself", async () => {
  const reached: Record<string, Party[]> = {
    [A]: [party(B, ["1"]), party(D, ["2"])],
    // the largest amount went straight back, which leads nowhere new
    [B]: [party(A, ["3"]), party(C, ["4"])],
    [C]: [party(D, ["5"])],
    [D]: [party(address("E"), ["6"])],
  };
  const trails = await follow((at) => reached[at], {
    names: new Map([[D, EXCHANGE]]),
  });
  expect(trails.map(visited)).toEqual([[B], [B, C], [B, C, D]]);
});

test("money that only went back is followed there, and no further", async () => {
  const dust = party(C, ["4"], "XLM", 0.001);
  const trails = await follow((at) =>
    at === A ? [party(B, ["1"])] : [party(A, ["3"]), dust],
  );
  expect(trails.map(visited)).toEqual([[B], [B, A]]);
});

test("following stops where the money was split into small parts", async () => {
  const trails = await follow((at) =>
    at === A
      ? [party(B, ["1"])]
      : [party(C, ["2"], "XLM", 0.04), party(D, ["3"], "XLM", 0.04)],
  );
  expect(trails.map(visited)).toEqual([[B]]);
});

test("following goes on through a trade, but does not trade in circles", async () => {
  const trails = await follow((at) =>
    at === B
      ? [party(B, ["2"], USDC), party(C, ["3"])]
      : at === A
        ? [party(B, ["1"])]
        : [],
  );
  expect(trails.at(-1)).toMatchObject([
    { address: B, asset: "XLM" },
    { address: B, asset: USDC },
    { address: C },
  ]);

  const circles = await follow((at) =>
    at === A ? [party(B, ["1"])] : [party(B, ["2"], USDC)],
  );
  expect(circles.at(-1)).toHaveLength(2);
});

test("following stops at an account too busy to tell money apart", async () => {
  const trails = await follow((at) => [party(at === A ? B : C, ["1"])], {
    isBusy: true,
  });
  expect(trails.map(visited)).toEqual([[B]]);
});

test("following again replaces its own side of the trail only", async () => {
  const trails = await follow((at) => (at === A ? [party(B, ["1"])] : []), {}, [
    step(D),
    step(C, START, { side: "in" }),
  ]);
  expect(trails.map(visited)).toEqual([[C, B]]);
});

test("following stops after a few hops even when the money never rests", async () => {
  let next = 0;
  const trails = await follow(() => [
    party("G" + String(next++).padStart(55, "A"), ["1"]),
  ]);
  expect(trails).toHaveLength(6);
});
