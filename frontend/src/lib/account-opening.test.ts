import { afterEach, expect, test, vi } from "vitest";
import { fetchAccountOpening, openingLedger } from "./account-opening";
import { old } from "./ledger-lake-openings.fixture";

const ADDRESS = "GC7SA3Q7CFGSDL6PJPQJLAETLIA56WPCCLJ3WJ6YIIJF4QU6FOAEE6F5";
const OPENER = "GD6WU64OEP5C4LRBH6NK3MHYIA2ADN6K6II6EXPNVUR3ERBXT4AN4ACD";
const LEDGER = 65_731_000;
const AT = "2026-11-25T16:17:40Z";

afterEach(() => {
  vi.unstubAllGlobals();
});

function operation(ledger: number, index: number, fields: object) {
  return {
    id: String((BigInt(ledger) << 32n) + BigInt(4096 + index)),
    created_at: AT,
    ...fields,
  };
}

/** Horizon has these operations; the archive has the ledger of 2015. */
function historyHolds(records: object[]) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    return url.includes("amazonaws")
      ? new Response(old.file.slice().buffer)
      : Response.json({ _embedded: { records } });
  });
  return asked;
}

test("the sequence number names the ledger that opened the account", () => {
  expect(openingLedger("2390162185807793")).toBe(556_503);
  // one that never sent a transaction
  expect(openingLedger("284301468918349824")).toBe(66_194_094);
});

test("a young account is found in its history", async () => {
  const asked = historyHolds([
    operation(LEDGER, 1, {
      type: "create_account",
      account: ADDRESS,
      funder: OPENER,
    }),
    operation(LEDGER + 9, 1, { type: "payment", to: ADDRESS }),
  ]);

  await expect(
    fetchAccountOpening("mainnet", ADDRESS, LEDGER),
  ).resolves.toEqual({ at: AT, by: OPENER });
  expect(asked).toHaveLength(1);
});

test("a sponsor that announces itself first is not the opener", async () => {
  historyHolds([
    operation(LEDGER, 1, { type: "begin_sponsoring_future_reserves" }),
    operation(LEDGER, 2, {
      type: "create_account",
      account: ADDRESS,
      funder: OPENER,
    }),
  ]);

  await expect(
    fetchAccountOpening("mainnet", ADDRESS, LEDGER),
  ).resolves.toEqual({ at: AT, by: OPENER });
});

test("XLM sent by a contract opens an account as well", async () => {
  const contract = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
  historyHolds([
    operation(LEDGER, 1, {
      type: "invoke_host_function",
      asset_balance_changes: [
        { type: "transfer", asset_type: "native", from: contract, to: OPENER },
        { type: "transfer", asset_type: "native", from: contract, to: ADDRESS },
      ],
    }),
  ]);

  await expect(
    fetchAccountOpening("mainnet", ADDRESS, LEDGER),
  ).resolves.toEqual({ at: AT, by: contract });
});

test("an account older than the history is looked up in the archive", async () => {
  // years later, the oldest thing the history still has
  historyHolds([operation(LEDGER, 1, { type: "payment", to: old.address })]);

  await expect(
    fetchAccountOpening("mainnet", old.address, old.ledger),
  ).resolves.toEqual({ at: old.at, by: old.by });
});

test("a ledger that did not open the account settles nothing", async () => {
  historyHolds([]);

  await expect(
    fetchAccountOpening("mainnet", ADDRESS, old.ledger),
  ).resolves.toBeUndefined();
});
