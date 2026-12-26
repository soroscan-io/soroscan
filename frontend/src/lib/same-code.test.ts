import { StrKey } from "@stellar/stellar-sdk/base";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "@/lib/failover";
import { ASSETS_PAGE, type AssetStatRecord } from "@/lib/horizon/client";
import { fetchSameCode, holdersOf, mostHeldFirst } from "./same-code";

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function issuer(seed: number): string {
  const bytes = new Uint8Array(32);
  new DataView(bytes.buffer).setUint32(0, seed);
  return StrKey.encodeEd25519PublicKey(bytes);
}

function asset(asset_issuer: string, authorized: number): AssetStatRecord {
  return {
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer,
    accounts: { authorized },
  };
}

/** Lists assets the way Horizon does: by issuer text, after the cursor. */
function serve(assets: AssetStatRecord[]) {
  const sorted = assets.toSorted((a, b) =>
    a.asset_issuer < b.asset_issuer ? -1 : 1,
  );
  const cursors: Array<string | null> = [];
  const fetchMock = vi.fn(async (input: unknown) => {
    const params = new URL(String(input)).searchParams;
    const cursor = params.get("cursor");
    cursors.push(cursor);
    const after = cursor?.split("_")[1] ?? "";
    const records = sorted
      .filter(({ asset_issuer }) => asset_issuer > after)
      .slice(0, Number(params.get("limit")));
    return new Response(JSON.stringify({ _embedded: { records } }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return cursors;
}

test("finds every asset of a code exactly once, most held first", async () => {
  // spread over the whole range of keys, with more than a page in one part
  const spread = Array.from({ length: 700 }, (_, i) =>
    asset(issuer(i * 6_135_667), i),
  );
  const crowded = Array.from({ length: ASSETS_PAGE + 50 }, (_, i) =>
    asset(issuer(4_000_000_000 + i), 0),
  );
  serve([...spread, ...crowded]);

  const found = await fetchSameCode("mainnet", "USDC");

  const issuers = found.map(({ asset_issuer }) => asset_issuer);
  expect(new Set(issuers).size).toBe(spread.length + crowded.length);
  expect(issuers).toHaveLength(spread.length + crowded.length);
  expect(holdersOf(found[0])).toBe(699);
});

test("starts each part at a real address, in the order of the text", async () => {
  const cursors = serve([]);
  await fetchSameCode("mainnet", "AQUA");
  await fetchSameCode("mainnet", "AlphabetGo");

  const starts = cursors
    .slice(1, 8)
    .map((cursor) => cursor?.split("_")[1] ?? "");
  expect(starts.every((start) => StrKey.isValidEd25519PublicKey(start))).toBe(
    true,
  );
  expect(starts).toEqual(starts.toSorted());
  expect(cursors[1]).toMatch(/^AQUA_G.*_credit_alphanum4$/);
  expect(cursors[9]).toMatch(/^AlphabetGo_G.*_credit_alphanum12$/);
});

test("counts holders whose balance is frozen or limited as well", () => {
  const record = {
    ...asset(issuer(1), 5),
    accounts: {
      authorized: 5,
      authorized_to_maintain_liabilities: 2,
      unauthorized: 1,
    },
  };
  expect(holdersOf(record)).toBe(8);
  expect(mostHeldFirst([asset(issuer(2), 6), record])[0]).toBe(record);
});
