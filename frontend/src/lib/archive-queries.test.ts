import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  askOrOpen,
  findArchived,
  placedTransactionQuery,
} from "./archive-queries";
import { resetFailoverState } from "./failover";
import { BeforeHistoryError, NotFoundError } from "./horizon/client";
import { batch, hash, ledger } from "./ledger-lake.fixture";
import { lakeObjectKey } from "./ledger-lake";

const ELSEWHERE = ledger + 1;

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface World {
  /** the ledgers that the index names, or nothing when it is silent */
  index?: number[];
  /** what the archive answers for a ledger, 404 for all others */
  archive?: Record<number, () => Response>;
}

/** Answers from a small world, and keeps what was asked of it. */
function live({ index, archive = {} }: World) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/transactions/")) {
        asked.push("index");
        return index === undefined
          ? new Response("{}", { status: 503 })
          : Response.json({
              ledgers: index,
              first_ledger: 3,
              last_ledger: 66_000_000,
            });
      }
      const named = Object.keys(archive).find((sequence) =>
        url.endsWith(lakeObjectKey(Number(sequence))),
      );
      asked.push(named ?? "no such file");
      return named === undefined
        ? new Response("", { status: 404 })
        : archive[Number(named)]();
    }),
  );
  return asked;
}

const file = () => new Response(batch.slice().buffer);
const broken = () => new Response("", { status: 503 });
const client = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

test("only what is not there is looked for in the archive", async () => {
  const absence = new NotFoundError("/ledgers/3");
  const failure = new Error("no answer");
  const refuse = (error: Error) => () => Promise.reject(error);
  const open = vi.fn(async () => "archive");

  await expect(askOrOpen(async () => "horizon", open)).resolves.toBe("horizon");
  await expect(askOrOpen(refuse(failure), open)).rejects.toBe(failure);
  expect(open).not.toHaveBeenCalled();

  await expect(askOrOpen(refuse(absence), open)).resolves.toBe("archive");
  await expect(
    askOrOpen(refuse(new BeforeHistoryError("/ledgers/3")), open),
  ).resolves.toBe("archive");

  await expect(
    askOrOpen(refuse(absence), refuse(new NotFoundError("archive"))),
  ).rejects.toBe(absence);
  await expect(askOrOpen(refuse(absence), refuse(failure))).rejects.toBe(
    failure,
  );
});

test("a link that names the ledger spares the question to the index", async () => {
  const asked = live({ archive: { [ledger]: file } });

  const found = await findArchived(client(), {
    network: "mainnet",
    hash,
    ledger,
  });

  expect(found.record().hash).toBe(hash);
  expect(asked).toEqual([String(ledger)]);
});

test("a link that names the wrong ledger does not hide a transaction", async () => {
  const asked = live({ index: [ledger], archive: { [ledger]: file } });

  const found = await findArchived(client(), {
    network: "mainnet",
    hash,
    ledger: ELSEWHERE,
  });

  expect(found.record().ledger).toBe(ledger);
  expect(asked).toEqual(["no such file", "index", String(ledger)]);
});

test("a ledger is read once for all that is asked about it", async () => {
  const asked = live({ index: [ledger], archive: { [ledger]: file } });
  const shared = client();
  const wanted = { network: "mainnet", hash } as const;

  await Promise.all([
    findArchived(shared, wanted),
    findArchived(shared, wanted),
    findArchived(shared, { ...wanted, ledger }),
  ]);

  expect(asked.toSorted()).toEqual([String(ledger), "index"]);
});

test("a transaction is found by its place alone", async () => {
  const asked = live({ archive: { [ledger]: file } });
  const shared = client();
  const query = (place: number) =>
    shared.fetchQuery(placedTransactionQuery("mainnet", { ledger, place }));

  const entry = await query(0);

  expect(entry).toMatchObject({ hash, archivedIn: ledger });
  expect(entry.operations).toHaveLength(1);
  expect(entry.operations[0].transaction_hash).toBe(hash);
  await expect(query(1)).rejects.toThrow(NotFoundError);
  expect(asked).toEqual([String(ledger)]);
});

test("a place says nothing when its ledger cannot be read", async () => {
  live({ archive: { [ledger]: broken } });
  const at = (sequence: number) =>
    client().fetchQuery(
      placedTransactionQuery("mainnet", { ledger: sequence, place: 0 }),
    );

  await expect(at(ledger)).rejects.toThrow("503");
  await expect(at(ELSEWHERE)).rejects.toThrow(NotFoundError);
});

test("a ledger named by mistake does not hold the hash, and is no answer", async () => {
  live({ index: [ledger], archive: { [ledger]: file } });

  await expect(
    findArchived(client(), { network: "mainnet", hash: "ff".repeat(32) }),
  ).rejects.toThrow(NotFoundError);
});

test.each([
  ["the index is silent", {}],
  ["the index knows of none", { index: [] }],
])("a transaction is not there when %s", async (_, world) => {
  live(world);

  await expect(
    findArchived(client(), { network: "mainnet", hash }),
  ).rejects.toThrow(NotFoundError);
});

test("a ledger that cannot be read leaves it open, unless another one has it", async () => {
  live({
    index: [ELSEWHERE, ledger],
    archive: { [ELSEWHERE]: broken, [ledger]: file },
  });
  const wanted = { network: "mainnet", hash } as const;

  await expect(findArchived(client(), wanted)).resolves.toBeDefined();
  await expect(
    findArchived(client(), { ...wanted, hash: "ff".repeat(32) }),
  ).rejects.toThrow("503");
});
