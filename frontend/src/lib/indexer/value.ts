import { UpstreamError } from "@/lib/failover";
import { decimalToStroops } from "@/lib/format";
import {
  indexerGet,
  isMoment,
  isTextOrNone,
  type Entry,
} from "@/lib/indexer/client";
import type { FiguresDays } from "@/lib/indexer/figures";
import type { NetworkId } from "@/lib/network";

/** Some of a token that lies in a contract, and what it was worth then. */
export interface ValuePart {
  contract: string;
  /** the contract of the list that names it, where it is not on the list */
  of?: string;
  /** what it calls itself; untrusted text */
  name?: string;
  asset: string;
  amount: bigint;
  /** in ten-millionths of a dollar */
  usd: bigint;
  /** the contract where it really lies, which counts it as its own too */
  inside?: string;
}

/** The same for what one contract keeps of a token in one place. */
export const keyOf = ({ contract, asset, inside = "" }: ValuePart) =>
  `${contract} ${asset} ${inside}`;

/** What does not count, mostly because nobody knows a price for it. */
interface Unpriced {
  contract: string;
  of?: string;
  name?: string;
  asset?: string;
  /** its amount is only a claim, of a place that nobody can check */
  isUnproven?: boolean;
}

/** What some contracts kept at a moment. */
export interface Value {
  at: string;
  parts: ValuePart[];
  unpriced: Unpriced[];
  /** contracts that were read and have nothing, not even a token to name */
  empty?: string[];
}

const MOST_CONTRACTS = 100; // the index takes no more at once
const WHOLE = /^\d+$/;

function malformed(field: string): UpstreamError {
  return new UpstreamError(`indexer: malformed ${field}`);
}

function entriesOf(value: unknown, field: string): Entry[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "object" && item !== null)
  ) {
    throw malformed(field);
  }
  return value;
}

/** Which contract it is about, and how that came to be among the answers. */
function readKeeper({ contract, of, name }: Entry) {
  if (
    typeof contract !== "string" ||
    !isTextOrNone(of) ||
    !isTextOrNone(name)
  ) {
    throw malformed("contract of a value");
  }
  return { contract, of: of ?? undefined, name: name ?? undefined };
}

function readPart(entry: Entry): ValuePart {
  const { asset, amount, usd, inside } = entry;
  const worth = typeof usd === "string" ? decimalToStroops(usd) : undefined;
  if (
    typeof asset !== "string" ||
    typeof amount !== "string" ||
    !WHOLE.test(amount) ||
    worth === undefined ||
    !isTextOrNone(inside)
  ) {
    throw malformed("part of a value");
  }
  return {
    ...readKeeper(entry),
    asset,
    amount: BigInt(amount),
    usd: worth,
    inside: inside ?? undefined,
  };
}

/** A contract can have put its token into one other contract in several ways. */
function addUp(parts: ValuePart[]): ValuePart[] {
  const sums = new Map<string, ValuePart>();
  for (const part of parts) {
    const key = keyOf(part);
    const { amount, usd } = sums.get(key) ?? { amount: 0n, usd: 0n };
    sums.set(key, {
      ...part,
      amount: amount + part.amount,
      usd: usd + part.usd,
    });
  }
  return [...sums.values()];
}

function readUnpriced(entry: Entry): Unpriced {
  const { asset, unproven } = entry;
  if (!isTextOrNone(asset)) {
    throw malformed("part without a price");
  }
  return {
    ...readKeeper(entry),
    asset: asset ?? undefined,
    isUnproven: unproven === true || undefined,
  };
}

function readValue({ at, parts, unpriced }: Entry): Value {
  if (!isMoment(at)) {
    throw malformed("moment of a value");
  }
  const entries = entriesOf(parts, "parts of a value");
  const hasNoToken = ({ asset, amount }: Entry) =>
    asset == null && amount === "0";
  return {
    at,
    parts: addUp(entries.filter((entry) => !hasNoToken(entry)).map(readPart)),
    empty: entries
      .filter(hasNoToken)
      .map((entry) => readKeeper(entry).contract),
    unpriced: entriesOf(unpriced, "parts without a price").map(readUnpriced),
  };
}

const dayOf = ({ at }: Value) => at.slice(0, 10);

/** The same days of different contracts, put together. */
function together(answers: Value[][]): Value[] {
  const days = new Map<string, Value>();
  for (const value of answers.flat()) {
    const same = days.get(dayOf(value));
    // two of the asked contracts can both bring the same one along
    const told = new Set(
      [...(same?.parts ?? []), ...(same?.unpriced ?? [])].map(
        ({ contract }) => contract,
      ),
    );
    const isNew = ({ contract }: { contract: string }) => !told.has(contract);
    days.set(
      dayOf(value),
      same === undefined
        ? value
        : {
            at: same.at > value.at ? same.at : value.at,
            parts: [...same.parts, ...value.parts.filter(isNew)],
            unpriced: [...same.unpriced, ...value.unpriced.filter(isNew)],
            empty: [...(same.empty ?? []), ...(value.empty ?? [])],
          },
    );
  }
  return [...days.values()].toSorted((a, b) => (a.at < b.at ? -1 : 1));
}

/**
 * What contracts keep in dollars, oldest first and once a day: the newest
 * alone without a number of days, and of all contracts when none are named.
 * Contracts that the asked ones name come along with them.
 */
export async function fetchValue(
  network: NetworkId,
  { contracts, days }: { contracts?: string[]; days?: FiguresDays },
  signal?: AbortSignal,
): Promise<Value[]> {
  const ask = async (some?: string[]) => {
    const asked = [
      some && `contracts=${some.join(",")}`,
      days && `days=${days}`,
    ].filter(Boolean);
    const { values } = await indexerGet<{ values: unknown }>(
      network,
      `/contracts/value${asked.length === 0 ? "" : `?${asked.join("&")}`}`,
      signal,
    );
    return entriesOf(values, "response body").map(readValue);
  };
  if (contracts === undefined) {
    return ask();
  }
  const parts = [];
  for (let start = 0; start < contracts.length; start += MOST_CONTRACTS) {
    parts.push(ask(contracts.slice(start, start + MOST_CONTRACTS)));
  }
  const answers = await Promise.all(parts);
  return answers.length === 1 ? answers[0] : together(answers);
}
