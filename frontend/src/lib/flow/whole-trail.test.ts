import { describe, expect, it } from "vitest";
import { ownCard, readWholeTrail } from "@/lib/flow/whole-trail";
import { placeOfOperation } from "@/lib/flow/table";
import { START, type Step } from "@/lib/flow/trail";

const body = {
  amount: "170000000000000000000",
  count: 2,
  oldest: { closed_at: "2026-12-30T10:00:00Z" },
  newest: { closed_at: "2026-12-31T10:00:00Z" },
  last_closed_at: "2027-01-01T10:00:00Z",
  step_count: 4,
  end_count: 2,
  is_complete: false,
  ends: [
    {
      address: "GA",
      token: "XLM",
      amount: "169999999999999999999",
      share: "169999999999999999998",
      reason: "kept",
    },
    { token: "USDC-GB", amount: "1", share: "2", reason: "destroyed" },
  ],
};

describe("readWholeTrail", () => {
  it("keeps amounts that a number could not hold", () => {
    const trail = readWholeTrail(body);
    expect(trail.isComplete).toBe(false);
    expect(trail.stroops).toBe(170000000000000000000n);
    expect(trail.stops[0].money.stroops).toBe(169999999999999999999n);
    expect(trail.stops[0].share).toBe(169999999999999999998n);
    expect(trail.stops[1].money.asset).toBe("USDC-GB");
    expect(trail.stops[1].address).toBeUndefined();
  });

  it("refuses an answer that it does not fully understand", () => {
    const [first] = body.ends;
    for (const wrong of [
      {},
      { ...body, oldest: {} },
      { ...body, amount: undefined },
      { ...body, ends: undefined },
      { ...body, step_count: undefined },
      { ...body, is_complete: undefined },
      { ...body, ends: [{ ...first, reason: "stolen" }] },
      { ...body, ends: [{ ...first, amount: "1.5" }] },
      { ...body, ends: [{ ...first, token: undefined }] },
      { ...body, ends: [{ ...first, share: undefined }] },
    ]) {
      expect(() => readWholeTrail(wrong)).toThrow("malformed");
    }
  });
});

describe("placeOfOperation", () => {
  it("counts from 0 what an operation id counts from 1", () => {
    const id = (66_112_000n << 32n) + (6n << 12n) + 3n;
    expect(placeOfOperation(String(id))).toBe("66112000-5-2");
  });
});

describe("ownCard", () => {
  const step = (address: string, side: Step["side"], parent = START): Step => ({
    address,
    side,
    parent,
    since: "2",
    asset: "XLM",
  });
  const origin = { address: "GA", asset: "USDC-GI" };

  it("stays with the money of the account, however far its trail is open", () => {
    const steps = [
      step("GD", "in"),
      step("GB", "out"),
      step("GCC", "out", 1),
      step("GE", "out"),
    ];
    expect(ownCard(steps, origin, "9")).toEqual({
      address: "GA",
      asset: "USDC-GI",
      side: "out",
      party: steps[1],
      past: { before: "9" },
    });
  });

  it("is none for a look back or a contract", () => {
    const steps = [step("GC", "in"), step("CD", "out")];
    expect(ownCard(steps, origin, undefined)).toBeUndefined();
  });
});
