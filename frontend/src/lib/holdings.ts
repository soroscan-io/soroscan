import { StrKey } from "@stellar/stellar-sdk/base";
import { assetContract } from "@/lib/asset-contract";
import {
  contractDataKey,
  contractInstanceKey,
  decodeContractInstance,
  keyWord,
  tokenOf,
  type InstanceEntry,
} from "@/lib/contract";
import type { AssetRef } from "@/lib/horizon/client";
import type { Labels } from "@/lib/labels";
import { XLM } from "@/lib/market";
import { NETWORKS, type NetworkId } from "@/lib/network";
import { fetchLedgerEntries } from "@/lib/rpc/client";
import { decodeScVal, type ScDisplay } from "@/lib/scval";

type Xdr = typeof import("@stellar/stellar-sdk/xdr");

/** A token that a contract holds. */
export interface Holding {
  /** the contract that keeps the balances of the token */
  token: string;
  /** what the token stands for, unless it has code of its own */
  asset?: AssetRef;
  /** what a token with code of its own calls itself */
  symbol?: string;
  /** in the smallest units of the token */
  amount: bigint;
  /** missing for a token that does not say how many of them make one */
  decimals?: number;
  /** whether the issuer took away the right to send it */
  isFrozen: boolean;
}

export interface Holdings {
  /** XLM first, then by name, the tokens with code of their own last */
  held: Holding[];
  /** how many tokens were looked at, held or not */
  checked: number;
}

const MOST_NAMED = 100; // no contract names more tokens, bounds hostile ones

/** Every contract that is named anywhere in a value. */
function contractsIn(value: ScDisplay): string[] {
  switch (value.kind) {
    case "address":
      return value.address.startsWith("C") ? [value.address] : [];
    case "vec":
      return value.items.flatMap(contractsIn);
    case "map":
      return value.entries.flatMap(pairOf).flatMap(contractsIn);
    default:
      return [];
  }
}

function pairOf(entry: { key: ScDisplay; value: ScDisplay }): ScDisplay[] {
  return [entry.key, entry.value];
}

/**
 * The tokens a contract may hold, by their contracts. The ledger has no list
 * of them, so these are XLM, the known ones, and whatever the contract names.
 */
export function tokensToCheck(
  network: NetworkId,
  { storage }: InstanceEntry,
  { names, projects }: Labels,
): Map<string, AssetRef | undefined> {
  const known = [...(projects?.values() ?? [])].flatMap(({ tokens }) => tokens);
  const ofTheirOwn = [...names]
    .filter(
      ([address, { tags }]) =>
        address.startsWith("C") && tags?.includes("token"),
    )
    .map(([address]) => address);
  const named = storage.flatMap(pairOf).flatMap(contractsIn);
  return new Map<string, AssetRef | undefined>([
    ...[...ofTheirOwn, ...named.slice(0, MOST_NAMED)].map(
      (address) => [address, undefined] as const,
    ),
    ...known.map(
      (asset) =>
        [assetContract(network, asset.code, asset.issuer), asset] as const,
    ),
    [NETWORKS[network].xlmContract, XLM],
  ]);
}

function balanceKey(xdr: Xdr, token: string, holder: string): string {
  const { ScVal, ScAddress, ContractId } = xdr;
  return contractDataKey(
    xdr,
    token,
    ScVal.scvVec([
      ScVal.scvSymbol("Balance"),
      ScVal.scvAddress(
        ScAddress.scAddressTypeContract(
          new ContractId(StrKey.decodeContract(holder)),
        ),
      ),
    ]),
  );
}

/** Whose entry it is, and what stands in it. */
function readEntry(xdr: Xdr, dataXdr: string) {
  const entry = xdr.LedgerEntryData.fromXdr(dataXdr, "base64");
  if (
    entry.type !== "contractData" ||
    entry.contractData.contract.type !== "scAddressTypeContract"
  ) {
    throw new TypeError("not something that a contract keeps");
  }
  const { contract, val } = entry.contractData;
  return {
    contract: StrKey.encodeContract(contract.contractId.toBytes()),
    value: decodeScVal(val.toXdr("base64")),
  };
}

/**
 * Tokens keep a balance as a mere number, and the contract that the network
 * gives every asset keeps the rights of the holder beside it.
 */
function balanceIn(
  value?: ScDisplay,
): Pick<Holding, "amount" | "isFrozen"> | undefined {
  if (value?.kind === "text" && value.type === "i128") {
    return { amount: BigInt(value.text), isFrozen: false };
  }
  if (value?.kind !== "map") {
    return undefined;
  }
  const valueOf = (name: string) =>
    value.entries.find(({ key }) => keyWord(key) === name)?.value;
  const right = valueOf("authorized");
  const balance = balanceIn(valueOf("amount"));
  return (
    balance && {
      ...balance,
      isFrozen: right?.kind === "text" && right.text === "false",
    }
  );
}

const MOST_KEYS = 200; // a provider takes no more at once

async function readAll(
  network: NetworkId,
  keys: string[],
  signal?: AbortSignal,
): Promise<string[]> {
  const requests = [];
  for (let start = 0; start < keys.length; start += MOST_KEYS) {
    const some = keys.slice(start, start + MOST_KEYS);
    requests.push(fetchLedgerEntries(network, some, signal));
  }
  const answers = await Promise.all(requests);
  return answers.flatMap(({ entries }) =>
    entries.map((entry) => entry.dataXdr),
  );
}

const ASSET_DECIMALS = 7;
const MOST_DECIMALS = 38; // an amount has no more digits than that

const DETAILS = ["metadata", "meta"];

/** What is known of a token by the contract that keeps it. */
export type TokenDetails = Pick<Holding, "asset" | "symbol" | "decimals">;

/** What a token says about itself, in the places where most of them do. */
function describe(instance: InstanceEntry): TokenDetails {
  const asset = tokenOf(instance);
  if (asset !== undefined) {
    return { asset, decimals: ASSET_DECIMALS };
  }
  const details = instance.storage
    .filter(({ key }) => DETAILS.includes(keyWord(key) ?? ""))
    .flatMap(({ value }) => (value.kind === "map" ? value.entries : []));
  const textOf = (...words: string[]) => {
    const found = [...details, ...instance.storage].find(({ key }) =>
      words.includes(keyWord(key) ?? ""),
    )?.value;
    return found?.kind === "text" ? found.text : undefined;
  };
  const decimals = textOf("decimal", "decimals") ?? "";
  return {
    symbol: textOf("symbol") || undefined,
    decimals:
      /^\d{1,2}$/.test(decimals) && Number(decimals) <= MOST_DECIMALS
        ? Number(decimals)
        : undefined,
  };
}

/** Asks some contracts about the token of each. Those that are gone are left out. */
export async function fetchTokenDetails(
  network: NetworkId,
  tokens: string[],
  signal?: AbortSignal,
): Promise<Map<string, TokenDetails>> {
  const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
  const keys = await Promise.all(tokens.map(contractInstanceKey));
  const found = await readAll(network, keys, signal);
  const described = await Promise.all(
    found.map(async (dataXdr) => {
      const instance = await decodeContractInstance(dataXdr);
      const { contract } = readEntry(xdr, dataXdr);
      return [contract, instance ? describe(instance) : {}] as const;
    }),
  );
  return new Map(described);
}

function rankOf({ asset }: Holding): number {
  if (asset === undefined) {
    return 2;
  }
  return asset.issuer === undefined ? 0 : 1;
}

function nameOf({ asset, symbol, token }: Holding): string {
  return asset?.code ?? symbol ?? token;
}

/** Asks for the balance of a contract in every token it may hold. */
export async function fetchHoldings(
  network: NetworkId,
  contractId: string,
  tokens: Map<string, AssetRef | undefined>,
  signal?: AbortSignal,
): Promise<Holdings> {
  const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
  const keys = [...tokens.keys()].map((token) =>
    balanceKey(xdr, token, contractId),
  );
  const balances = (await readAll(network, keys, signal)).flatMap((dataXdr) => {
    const { contract: token, value } = readEntry(xdr, dataXdr);
    const balance = balanceIn(value);
    return balance && balance.amount > 0n ? [{ token, ...balance }] : [];
  });
  const unknown = balances
    .map(({ token }) => token)
    .filter((token) => tokens.get(token) === undefined);
  const details = await fetchTokenDetails(network, unknown, signal);
  const held = balances.map((balance): Holding => {
    const asset = tokens.get(balance.token);
    return {
      ...balance,
      ...(asset === undefined
        ? details.get(balance.token)
        : { asset, decimals: ASSET_DECIMALS }),
    };
  });
  return {
    held: held.toSorted(
      (a, b) => rankOf(a) - rankOf(b) || nameOf(a).localeCompare(nameOf(b)),
    ),
    checked: tokens.size,
  };
}
