import { afterEach, expect, test, vi } from "vitest";
import {
  fetchArchivedMeta,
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

test("only the public network is archived under this program", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);

  await expect(
    fetchArchivedMeta("testnet", 63731687, "ab"),
  ).resolves.toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("a ledger the archive does not have resolves to nothing", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 404 })),
  );

  await expect(
    fetchArchivedMeta("mainnet", 63731687, "ab"),
  ).resolves.toBeUndefined();
});

test("a sequence that is not a whole number never reaches the network", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);

  await expect(
    fetchArchivedMeta("mainnet", Number.NaN, "ab"),
  ).resolves.toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("the meta of the asked-for transaction is picked out of the ledger", async () => {
  const { batch, hash, meta } = await import("./ledger-lake.fixture");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(batch.slice().buffer)),
  );

  await expect(fetchArchivedMeta("mainnet", 100, hash)).resolves.toBe(meta);
});

test("a ledger closed under protocol 30 still gives up its meta", async () => {
  const { batch, hash, ledger, meta } =
    await import("./ledger-lake-protocol30.fixture");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(batch.slice().buffer)),
  );

  await expect(fetchArchivedMeta("mainnet", ledger, hash)).resolves.toBe(meta);
});

test("a ledger without the transaction it was asked for resolves to nothing", async () => {
  const { batch } = await import("./ledger-lake.fixture");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(batch.slice().buffer)),
  );

  await expect(
    fetchArchivedMeta("mainnet", 100, "ff".repeat(32)),
  ).resolves.toBeUndefined();
});

test("an unreachable archive costs the caller nothing", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("network down");
    }),
  );

  await expect(
    fetchArchivedMeta("mainnet", 100, "ab"),
  ).resolves.toBeUndefined();
});

test("bytes the archive cannot have written resolve to nothing", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(Uint8Array.from([1, 2, 3]).buffer)),
  );

  await expect(
    fetchArchivedMeta("mainnet", 100, "ab"),
  ).resolves.toBeUndefined();
});

/** The archive holds this file, whichever is asked for. */
function archiveHolds(file: Uint8Array) {
  const fetchMock = vi.fn(async () => new Response(file.slice().buffer));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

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
