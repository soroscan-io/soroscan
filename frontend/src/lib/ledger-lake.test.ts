import { afterEach, expect, test, vi } from "vitest";
import { NotFoundError } from "@/lib/horizon/client";
import {
  fetchArchivedLedger,
  fetchArchivedOpening,
  lakeObjectKey,
} from "./ledger-lake";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a ledger sits in the partition its sequence falls into", () => {
  // the archive names both partition and file by the complement of the
  // sequence, so listings run newest first
  expect(lakeObjectKey(63731687)).toBe(
    "FC3451FF--63680000-63743999/FC338818--63731687.xdr.zst",
  );
});

test("the first ledger of a partition opens it", () => {
  expect(lakeObjectKey(63680000)).toBe(
    "FC3451FF--63680000-63743999/FC3451FF--63680000.xdr.zst",
  );
});

test("the last ledger of a partition still belongs to it", () => {
  expect(lakeObjectKey(63743999)).toBe(
    "FC3451FF--63680000-63743999/FC335800--63743999.xdr.zst",
  );
});

/** The archive holds this file, whichever is asked for. */
function archiveHolds(file: Uint8Array) {
  const fetchMock = vi.fn(async () => new Response(file.slice().buffer));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

test.each([
  ["a test network", "testnet", 63731687],
  ["what is no whole number", "mainnet", Number.NaN],
] as const)(
  "no archive is asked for a ledger of %s",
  async (_, network, sequence) => {
    const fetchMock = archiveHolds(new Uint8Array());

    await expect(fetchArchivedLedger(network, sequence)).rejects.toThrow(
      NotFoundError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

test("a ledger the archive does not have is not there", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 404 })),
  );

  await expect(fetchArchivedLedger("mainnet", 63731687)).rejects.toThrow(
    NotFoundError,
  );
});

test.each([
  ["protocol 27", () => import("./ledger-lake.fixture")],
  ["protocol 30", () => import("./ledger-lake-protocol30.fixture")],
])("a ledger gives up the meta of its transaction: %s", async (_, load) => {
  const { batch, hash, ledger, meta } = await load();
  archiveHolds(batch);

  const { find } = await fetchArchivedLedger("mainnet", ledger);

  expect(find(hash)?.metaXdr()).toBe(meta);
  expect(find("ff".repeat(32))).toBeUndefined();
});

test("trouble with the archive is not taken for a ledger that is not there", async () => {
  const { batch, ledger } = await import("./ledger-lake.fixture");
  const troubles: Array<() => Promise<Response>> = [
    async () => new Response("", { status: 503 }),
    async () => new Response(Uint8Array.from([1, 2, 3])),
    async () => new Response(batch.slice(0, 1000)),
    async () => {
      throw new Error("network down");
    },
  ];

  for (const trouble of troubles) {
    vi.stubGlobal("fetch", vi.fn(trouble));
    const failure = await fetchArchivedLedger("mainnet", ledger).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(NotFoundError);
  }
  archiveHolds(batch);
  await expect(fetchArchivedLedger("mainnet", ledger + 1)).rejects.toThrow(
    "another one",
  );
});

test.each(["old", "feeBumped", "muxed"] as const)(
  "the ledger that opened an account says when and by whom: %s",
  async (name) => {
    const { [name]: opening } = await import("./ledger-lake-openings.fixture");
    const fetchMock = archiveHolds(opening.file);

    await expect(
      fetchArchivedOpening("mainnet", opening.ledger, opening.address),
    ).resolves.toEqual({ at: opening.at, by: opening.by });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(lakeObjectKey(opening.ledger)),
      expect.anything(),
    );
  },
);

test("two accounts asking for one address leave the opener open", async () => {
  const { contested } = await import("./ledger-lake-openings.fixture");
  archiveHolds(contested.file);

  await expect(
    fetchArchivedOpening("mainnet", contested.ledger, contested.address),
  ).resolves.toEqual({ at: contested.at, by: undefined });
});

test("a ledger that opened another account answers nothing", async () => {
  const { old, muxed } = await import("./ledger-lake-openings.fixture");
  archiveHolds(old.file);

  await expect(
    fetchArchivedOpening("mainnet", old.ledger, muxed.address),
  ).resolves.toBeUndefined();
});

test("an archive that cannot be read is not taken for an answer", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 503 })),
  );

  await expect(fetchArchivedOpening("mainnet", 556503, "G")).rejects.toThrow(
    "503",
  );
});

test("a ledger the network has not reached yet opened nothing", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 404 })),
  );

  await expect(
    fetchArchivedOpening("mainnet", 2_147_483_647, "G"),
  ).resolves.toBeUndefined();
});

test("no archive is asked for an account of a test network", async () => {
  const fetchMock = archiveHolds(new Uint8Array());

  await expect(
    fetchArchivedOpening("testnet", 556503, "G"),
  ).resolves.toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});
