import { UpstreamError } from "@/lib/failover";
import {
  indexerGet,
  isCount,
  isMoment,
  isTextOrNone,
  type Entry,
} from "@/lib/indexer/client";
import type { NetworkId } from "@/lib/network";

/** Where a vault puts a part of what it keeps. */
export interface VaultPart {
  contract: string;
  /** what the vault calls it; untrusted text */
  name?: string;
  amount: bigint;
  isPaused: boolean;
  /** the pool that it lends the money to, by its own words */
  lentTo?: string;
  /** whether more than its own word tells that the money is there */
  isKnown: boolean;
}

/** Keeps one token for its depositors, who own shares of all of it. */
export interface Vault {
  kind: "vault";
  /** missing for a vault that does not say which token it keeps */
  asset?: string;
  total: bigint;
  /** comparable with those of the same vault only */
  shares: bigint;
  /** the contract that it works for, when it names one */
  strategy?: string;
  parts: VaultPart[];
  /** what is in none of the parts, when the vault says so */
  idle?: bigint;
  /**
   * What traders have won from it and not been paid yet, below zero when they
   * are losing. Missing when the vault stands against no traders, or when it
   * is not known.
   */
  owedToTraders?: bigint;
}

export interface Reserve {
  asset: string;
  supplied: bigint;
  borrowed: bigint;
}

/** Lends out what others supply to it. */
export interface Lending {
  kind: "lending";
  reserves: Reserve[];
}

/** Keeps tokens that are swapped for each other. */
export interface Pool {
  kind: "pool";
  tokens: { asset: string; amount: bigint }[];
}

/** Lets traders bet on a price, against a vault. */
export interface Market {
  kind: "market";
  asset: string;
  vault: string;
  long: bigint;
  short: bigint;
  longMargin: bigint;
  shortMargin: bigint;
}

type FiguresKind = (Vault | Lending | Pool | Market)["kind"];

/**
 * What a contract said about itself at a moment. All amounts are in the
 * smallest units of their token.
 */
export type Figures<Said = Vault | Lending | Pool | Market> = Said & {
  contract: string;
  /** the contract of the list that names it, where it is not on the list */
  of?: string;
  /** what it calls itself; untrusted text */
  name?: string;
  /** whether anybody can create one like it with the contract that names it */
  isOpen?: boolean;
  takenAt: string;
};

/** How many days back the readings of a contract go. */
export type FiguresDays = 7 | 30 | 90 | 365;

const MOST_CONTRACTS = 100; // the index takes no more at once

const WHOLE = /^\d+$/;
const SIGNED = /^-?\d+$/;

function amountIn(entry: Entry, field: string, shape = WHOLE): bigint {
  const value = entry[field];
  if (typeof value !== "string" || !shape.test(value)) {
    throw new UpstreamError(`indexer: malformed ${field}`);
  }
  return BigInt(value);
}

function textIn(entry: Entry, field: string): string {
  const value = entry[field];
  if (typeof value !== "string") {
    throw new UpstreamError(`indexer: malformed ${field}`);
  }
  return value;
}

function textOrNoneIn(entry: Entry, field: string): string | undefined {
  const value = entry[field];
  if (!isTextOrNone(value)) {
    throw new UpstreamError(`indexer: malformed ${field}`);
  }
  return value ?? undefined;
}

function entriesIn(entry: Entry, field: string): Entry[] {
  const value = entry[field];
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "object" && item !== null)
  ) {
    throw new UpstreamError(`indexer: malformed ${field}`);
  }
  return value;
}

function readVault(entry: Entry): Vault {
  return {
    kind: "vault",
    asset: textOrNoneIn(entry, "asset"),
    total: amountIn(entry, "total"),
    shares: amountIn(entry, "shares"),
    strategy: textOrNoneIn(entry, "strategy"),
    parts: entriesIn(entry, "parts").map((part) => ({
      contract: textIn(part, "contract"),
      name: textOrNoneIn(part, "name"),
      amount: amountIn(part, "amount"),
      isPaused: part.paused === true,
      lentTo: textOrNoneIn(part, "lent_to"),
      isKnown: part.is_known !== false,
    })),
    idle: entry.idle == null ? undefined : amountIn(entry, "idle"),
    owedToTraders:
      entry.owed_to_traders == null
        ? undefined
        : amountIn(entry, "owed_to_traders", SIGNED),
  };
}

function readLending(entry: Entry): Lending {
  return {
    kind: "lending",
    reserves: entriesIn(entry, "reserves").map((reserve) => ({
      asset: textIn(reserve, "asset"),
      supplied: amountIn(reserve, "supplied"),
      borrowed: amountIn(reserve, "borrowed"),
    })),
  };
}

function readPool(entry: Entry): Pool {
  return {
    kind: "pool",
    tokens: entriesIn(entry, "tokens").map((token) => ({
      asset: textIn(token, "asset"),
      amount: amountIn(token, "amount"),
    })),
  };
}

function readMarket(entry: Entry): Market {
  return {
    kind: "market",
    asset: textIn(entry, "asset"),
    vault: textIn(entry, "vault"),
    long: amountIn(entry, "long"),
    short: amountIn(entry, "short"),
    longMargin: amountIn(entry, "long_margin"),
    shortMargin: amountIn(entry, "short_margin"),
  };
}

const READERS = {
  vault: readVault,
  lending: readLending,
  pool: readPool,
  market: readMarket,
};

function isKnownKind(kind: unknown): kind is FiguresKind {
  return typeof kind === "string" && Object.hasOwn(READERS, kind);
}

function readFigures(entry: Entry): Figures[] {
  const { contract, taken_at: takenAt, ledger, kind } = entry;
  if (
    typeof contract !== "string" ||
    !isMoment(takenAt) ||
    !isCount(ledger) ||
    typeof kind !== "string"
  ) {
    throw new UpstreamError("indexer: malformed figures");
  }
  if (!isKnownKind(kind)) {
    return []; // the index can learn of a kind before this site does
  }
  const said = entry[kind];
  if (typeof said !== "object" || said === null) {
    throw new UpstreamError(`indexer: malformed ${kind}`);
  }
  return [
    {
      contract,
      of: textOrNoneIn(entry, "of"),
      name: textOrNoneIn(entry, "name"),
      isOpen: entry.open === true || undefined,
      takenAt,
      ...READERS[kind](said as Entry),
    },
  ];
}

async function getFigures(
  network: NetworkId,
  path: string,
  signal?: AbortSignal,
): Promise<Figures[]> {
  const { figures } = await indexerGet<{ figures: Entry[] }>(
    network,
    path,
    signal,
  );
  if (
    !Array.isArray(figures) ||
    !figures.every((entry) => typeof entry === "object" && entry !== null)
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  return figures.flatMap(readFigures);
}

/**
 * The newest figures of some contracts, and of those that they name. Those that
 * keep nothing for others, or that cannot be read, are left out.
 */
export async function fetchFigures(
  network: NetworkId,
  contracts: string[],
  signal?: AbortSignal,
): Promise<Figures[]> {
  const parts = [];
  for (let start = 0; start < contracts.length; start += MOST_CONTRACTS) {
    const some = contracts.slice(start, start + MOST_CONTRACTS);
    parts.push(
      getFigures(
        network,
        `/contracts/figures?contracts=${some.join(",")}`,
        signal,
      ),
    );
  }
  const figures = (await Promise.all(parts)).flat();
  // two of the asked contracts can both bring the same one along
  return [...new Map(figures.map((one) => [one.contract, one])).values()];
}

/** What a contract said within the last days, oldest first. */
export function fetchPastFigures(
  network: NetworkId,
  contract: string,
  days: FiguresDays,
  signal?: AbortSignal,
): Promise<Figures[]> {
  return getFigures(
    network,
    `/contracts/${contract}/figures?days=${days}`,
    signal,
  );
}
