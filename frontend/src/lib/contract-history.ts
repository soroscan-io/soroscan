import type { ContractExecutable } from "@/lib/contract";
import { formatDay } from "@/lib/format";
import type { LifeEvent, LifePage } from "@/lib/indexer/client";
import { appPath } from "@/lib/network";
import type { ContractInstanceDetails } from "@/lib/queries";
import type { LifeGap, RecentLife } from "@/lib/recent-life";

/**
 * Whom to name as the maker of a contract. An address that it is made from had
 * to agree, and whoever sent the transaction can only have passed it on. A
 * contract that makes others by itself names nobody, so there it is the one
 * who asked for it.
 */
export function makerOf({ deployer, source }: LifeEvent): string {
  return deployer ?? source;
}

/** The code that a contract keeps itself, so that all changes of it are known. */
export function ownCodeOf(executable: ContractExecutable): string | undefined {
  return executable.kind === "wasm" && executable.lender === undefined
    ? executable.wasmHash
    : undefined;
}

/** How a contract is now, which its history has to lead to. */
export interface ContractNow {
  /** the ledger that wrote it last; missing while nobody has said */
  lastWritten?: number;
  /** the code that it keeps itself, if it does */
  ownCode?: string;
}

export function nowOf(data?: ContractInstanceDetails): ContractNow {
  return {
    lastWritten: data?.lastModifiedLedgerSeq,
    ownCode: data?.instance && ownCodeOf(data.instance.executable),
  };
}

const isChange = ({ what }: LifeEvent) => what === "changed";
const isStart = ({ what }: LifeEvent) => what === "created";

/** The contract that keeps the code, where one uses the code of another. */
export function lenderIn(code: string): string | undefined {
  const end = code.indexOf(":");
  return end === -1 ? undefined : code.slice(0, end);
}

/** The code that a contract ran last, as far as the index knows. */
function lastCode({ events, made }: LifePage): string | undefined {
  return (events.find(isChange) ?? made)?.code;
}

/**
 * The ledgers after the index that can tell what it misses: how a contract
 * began, or how it came to the code that it runs. Undefined when it misses
 * neither.
 */
export function gapAfter(
  changes: LifePage,
  { lastWritten, ownCode }: ContractNow,
): LifeGap | undefined {
  const { made, lastLedger: indexedTo } = changes;
  const isBehind =
    made === undefined ||
    (ownCode !== undefined && ownCode !== lastCode(changes));
  return isBehind && lastWritten !== undefined && lastWritten > indexedTo
    ? { lastWritten, indexedTo }
    : undefined;
}

/**
 * Whether every change of its code is known. Whoever wrote a contract after the
 * end of the index can have changed its code and changed it back, which only
 * the archive tells.
 */
export function knowsAllChanges(
  { lastLedger }: LifePage,
  recent: RecentLife | undefined,
  { lastWritten = Infinity }: ContractNow,
): boolean {
  return lastWritten <= lastLedger || recent?.isWhole === true;
}

/** How often a contract got other code. */
export interface CodeChanges {
  times: number;
  /** of all changes, of those that the index has, or of some that there are */
  counted: "all" | "indexed" | "some";
  /** missing when there was none, or when only its result is known */
  last?: LifeEvent;
}

/**
 * Puts together how often the code of a contract changed. Undefined as long as
 * nobody knows.
 */
export function codeChanges(
  changes: LifePage,
  recent: RecentLife | undefined,
  now: ContractNow,
): CodeChanges | undefined {
  const newer = recent?.events ?? [];
  const code = newer[0]?.code ?? lastCode(changes);
  if (code === undefined) {
    return undefined;
  }
  const found = newer.filter(isChange);
  const times = changes.counts.changed + found.length;
  const last = found[0] ?? changes.events[0];
  if (knowsAllChanges(changes, recent, now)) {
    return { times, counted: "all", last };
  }
  if (now.ownCode !== undefined && code !== now.ownCode) {
    return { times: times + 1, counted: "some" };
  }
  return { times, counted: recent ? "some" : "indexed", last };
}

/**
 * What happened after the end of the index, where nobody can say yet who did
 * it. Its result alone shows in how the contract is now.
 */
export function untoldIn(
  changes: LifePage,
  recent: RecentLife | undefined,
  now: ContractNow,
): "created" | "changed" | undefined {
  const known = now.ownCode && codeChanges(changes, recent, now);
  if (known && known.times > 0 && known.last === undefined) {
    return "changed";
  }
  const isBegun = changes.made !== undefined || recent?.events.some(isStart);
  return isBegun ? undefined : "created";
}

/**
 * How many events there are in all, and how many of them changed the code.
 * Nothing can be counted from a beginning that nobody knows.
 */
export function sizesOf(
  { counts, made }: LifePage,
  /** what happened after those that are counted already */
  newer: LifeEvent[],
): { all?: number; ofCode?: number } {
  if (made === undefined && !newer.some(isStart)) {
    return {};
  }
  return {
    all: Object.values(counts).reduce(
      (sum, count) => sum + count,
      newer.length,
    ),
    ofCode: counts.changed + newer.filter(isChange).length,
  };
}

/**
 * What gave a contract the time that it has left, or "later" when that was
 * after all that is known. Undefined when the events do not tell.
 */
export function lastRenewal(
  events: LifeEvent[],
  liveUntil: number,
): LifeEvent | "later" | undefined {
  const last = events.find(({ until }) => until !== undefined);
  // providers say 0 of one that is archived, whenever that was
  const isLast = liveUntil === 0 || last?.until === liveUntil;
  return last === undefined || isLast ? last : "later";
}

/** The page of the transaction, which an old one is only found on by its ledger. */
export function pathTo({ txHash, ledger }: LifeEvent): string {
  return appPath(`/tx/${txHash}?ledger=${ledger}`);
}

/** The day within which the index ends. */
export function endOf({ lastClosedAt }: LifePage): string {
  return formatDay(Date.parse(lastClosedAt));
}
