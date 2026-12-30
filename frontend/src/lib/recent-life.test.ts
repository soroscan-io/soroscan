import { beforeEach, expect, test, vi } from "vitest";
import { fetchRecentLife } from "./recent-life";
import type { LedgerLife } from "@/lib/archive/contract-life";
import type { LifeEvent, LifeKind } from "@/lib/indexer/client";
import { fetchArchivedLedger } from "@/lib/ledger-lake";

vi.mock("@/lib/ledger-lake", () => ({ fetchArchivedLedger: vi.fn() }));

const CONTRACT = "CDWMA5P5CYR7JNUGTQVETOCSJZWSGNLEILF7JMBF3QIV5BKKVGDKKI4G";

const eventIn = (ledger: number, what: LifeKind): LifeEvent => ({
  what,
  ledger,
  closedAt: "2026-12-29T00:00:00Z",
  txHash: String(ledger),
  source: "GC6W52VIANBUNTGVW4AHRSIOZRUYBSHKVLSUJULMA6TUGU6TBMUOKICV",
});

/** The archive, with what each ledger did to the contract. */
function stubArchive(ledgers: Record<number, LedgerLife>) {
  vi.mocked(fetchArchivedLedger).mockImplementation(
    async (_network, sequence) =>
      ({ lifeOf: () => ledgers[sequence] }) as unknown as Awaited<
        ReturnType<typeof fetchArchivedLedger>
      >,
  );
}

const read = () =>
  vi.mocked(fetchArchivedLedger).mock.calls.map(([, sequence]) => sequence);

beforeEach(() => {
  vi.mocked(fetchArchivedLedger).mockReset();
});

test("goes from write to write back to where the contract was made", async () => {
  const [changed, created] = [eventIn(130, "changed"), eventIn(120, "created")];
  stubArchive({
    150: { events: [], writtenBefore: 130 },
    130: { events: [changed], writtenBefore: 120 },
    120: { events: [created] },
  });

  await expect(
    fetchRecentLife("mainnet", CONTRACT, { lastWritten: 150, indexedTo: 100 }),
  ).resolves.toEqual({ events: [changed, created], isWhole: true });
  expect(read()).toEqual([150, 130, 120]);
});

test("stops where the index knows the rest", async () => {
  const changed = eventIn(130, "changed");
  stubArchive({ 130: { events: [changed], writtenBefore: 100 } });

  await expect(
    fetchRecentLife("mainnet", CONTRACT, { lastWritten: 130, indexedTo: 100 }),
  ).resolves.toEqual({ events: [changed], isWhole: true });
  expect(read()).toEqual([130]);
});

test("gives up on one that is written all the time, and says so", async () => {
  const changed = eventIn(999, "changed");
  vi.mocked(fetchArchivedLedger).mockImplementation(
    async (_network, sequence) =>
      ({
        lifeOf: () => ({
          events: sequence === 999 ? [changed] : [],
          writtenBefore: sequence - 1,
        }),
      }) as unknown as Awaited<ReturnType<typeof fetchArchivedLedger>>,
  );

  await expect(
    fetchRecentLife("mainnet", CONTRACT, { lastWritten: 999, indexedTo: 100 }),
  ).resolves.toEqual({ events: [changed], isWhole: false });
  expect(read()).toHaveLength(6);
});

test.each([
  { about: "nothing", writtenBefore: undefined },
  { about: "itself", writtenBefore: 150 },
])(
  "does not go on from a ledger that names $about before it",
  async ({ writtenBefore }) => {
    stubArchive({ 150: { events: [], writtenBefore } });

    await expect(
      fetchRecentLife("mainnet", CONTRACT, {
        lastWritten: 150,
        indexedTo: 100,
      }),
    ).resolves.toEqual({ events: [], isWhole: false });
    expect(read()).toEqual([150]);
  },
);
