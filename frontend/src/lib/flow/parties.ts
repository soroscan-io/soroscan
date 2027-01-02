import type { Mark, Transfer } from "@/lib/flow/transfers";

/** Which way to look from an account: at money coming in or going out. */
export type Side = "in" | "out";

/** Everything one address sent to, or got from, the account in view. */
export interface Party {
  /** the account in view itself when it traded its own money */
  address: string;
  /** what the money was on the other end; a payment can convert it */
  asset: string;
  /** what left or reached the account in view */
  total: bigint;
  /** the same money on the other end, counted in `asset` */
  otherTotal: bigint;
  /** the part of all money on this side, from 0 to 1 */
  share: number;
  /** how many payments or trades, and the first and the last of them */
  count: number;
  oldest?: Mark;
  newest?: Mark;
  /** in the order they were read; missing where only their sum was */
  transfers?: Transfer[];
}

/** All that came in, or went out, as one asset. */
export interface Flowed {
  /** the largest of them */
  parties: Party[];
  /** how many there are in all, and what all of them add up to */
  partyCount: number;
  total: bigint;
  /** how many payments or trades */
  count: number;
}

export const NOTHING_FLOWED: Flowed = {
  parties: [],
  partyCount: 0,
  total: 0n,
  count: 0,
};

function ends({ from, to, sent, received }: Transfer, side: Side) {
  const sender = { address: from, money: sent };
  const recipient = { address: to, money: received };
  return side === "out"
    ? { own: sender, other: recipient }
    : { own: recipient, other: sender };
}

// money an account sends itself stays where it was, unless it was converted
function isMove({ from, to, sent, received }: Transfer): boolean {
  return from !== to || sent.asset !== received.asset;
}

/**
 * Who the account paid, or was paid by, in one asset, the largest total
 * first. Money that arrived as another asset is listed on its own, because
 * from there on it has to be followed as that asset.
 */
export function partiesOf(
  transfers: Transfer[],
  address: string,
  side: Side,
  asset: string,
): Party[] {
  const parties = new Map<string, Party>();
  let all = 0n;
  for (const transfer of transfers) {
    const { own, other } = ends(transfer, side);
    if (
      own.address !== address ||
      own.money.asset !== asset ||
      !isMove(transfer)
    ) {
      continue;
    }
    const key = `${other.address}/${other.money.asset}`;
    const party = parties.get(key) ?? {
      address: other.address,
      asset: other.money.asset,
      total: 0n,
      otherTotal: 0n,
      share: 0,
      count: 0,
      transfers: [],
    };
    const { id, at } = transfer;
    all += own.money.stroops;
    party.total += own.money.stroops;
    party.otherTotal += other.money.stroops;
    party.count += 1;
    party.transfers?.push(transfer);
    if (party.oldest === undefined || BigInt(id) < BigInt(party.oldest.id)) {
      party.oldest = { id, at };
    }
    if (party.newest === undefined || BigInt(id) > BigInt(party.newest.id)) {
      party.newest = { id, at };
    }
    parties.set(key, party);
  }
  return [...parties.values()]
    .map((party) => ({
      ...party,
      share: shareOf(party.total, all),
    }))
    .sort((a, b) => (a.total === b.total ? 0 : a.total > b.total ? -1 : 1));
}

/** A part of something, from 0 to 1. */
export function shareOf(part: bigint, whole: bigint): number {
  return whole === 0n ? 0 : Number((part * 10_000n) / whole) / 10_000;
}

/** The same for parties that are all there. */
export function flowedOf(parties: Party[]): Flowed {
  return {
    parties,
    partyCount: parties.length,
    total: parties.reduce((sum, party) => sum + party.total, 0n),
    count: parties.reduce((sum, party) => sum + party.count, 0),
  };
}

/**
 * The assets an account moved, the ones it used most first. What it sent
 * itself counts before what others sent it: anyone can flood an account with
 * tiny payments, but nobody can make it pay.
 */
export function assetsOf(transfers: Transfer[], address: string): string[] {
  const uses = new Map<string, Record<Side, number>>();
  for (const transfer of transfers.filter(isMove)) {
    for (const side of ["out", "in"] as const) {
      const { own } = ends(transfer, side);
      if (own.address === address) {
        const count = uses.get(own.money.asset) ?? { in: 0, out: 0 };
        count[side] += 1;
        uses.set(own.money.asset, count);
      }
    }
  }
  return [...uses.entries()]
    .sort(([, a], [, b]) => b.out - a.out || b.in - a.in)
    .map(([asset]) => asset);
}

/**
 * Reads a contract call that took one asset from the account and handed it
 * another as the trade it was, instead of a payment to the contract and an
 * unrelated one back.
 */
export function joinTrades(transfers: Transfer[], address: string): Transfer[] {
  const calls = new Map<string, Transfer[]>();
  for (const transfer of transfers) {
    calls.set(transfer.id, [...(calls.get(transfer.id) ?? []), transfer]);
  }
  return [...calls.values()].flatMap((call) => {
    const trade = call.length > 1 ? tradeOf(call, address) : undefined;
    return trade === undefined ? call : [trade];
  });
}

function tradeOf(call: Transfer[], address: string): Transfer | undefined {
  const net = new Map<string, bigint>();
  const add = (asset: string, stroops: bigint) =>
    net.set(asset, (net.get(asset) ?? 0n) + stroops);
  for (const { from, to, sent, received } of call) {
    if (from === address) {
      add(sent.asset, -sent.stroops);
    }
    if (to === address) {
      add(received.asset, received.stroops);
    }
  }
  const moved = [...net.entries()].map(([asset, stroops]) => ({
    asset,
    stroops,
  }));
  const [given, ...moreGiven] = moved.filter(({ stroops }) => stroops < 0n);
  const [got, ...moreGot] = moved.filter(({ stroops }) => stroops > 0n);
  if (!given || !got || moreGiven.length > 0 || moreGot.length > 0) {
    return undefined;
  }
  return {
    ...call[0],
    from: address,
    to: address,
    sent: { asset: given.asset, stroops: -given.stroops },
    received: got,
  };
}
