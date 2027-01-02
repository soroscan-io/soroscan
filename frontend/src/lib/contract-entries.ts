import { StrKey } from "@stellar/stellar-sdk/base";
import {
  contractInstanceKey,
  decodeContractInstance,
  type InstanceEntry,
} from "@/lib/contract";
import type { NetworkId } from "@/lib/network";
import { fetchLedgerEntries } from "@/lib/rpc/client";
import { decodeScVal } from "@/lib/scval";

type Xdr = typeof import("@stellar/stellar-sdk/xdr");

/** Whose entry it is, and what stands in it. */
export function readEntry(xdr: Xdr, dataXdr: string) {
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

const MOST_KEYS = 200; // a provider takes no more at once

/** The entries under any number of keys, in any order. */
export async function readAll(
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

/**
 * Some contracts themselves, as the ledger has them now. Those that are gone
 * are left out, and one that cannot be read is undefined.
 */
export async function fetchInstances(
  network: NetworkId,
  contracts: string[],
  signal?: AbortSignal,
): Promise<Map<string, InstanceEntry | undefined>> {
  const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
  const keys = await Promise.all(contracts.map(contractInstanceKey));
  const found = await readAll(network, keys, signal);
  return new Map(
    await Promise.all(
      found.map(
        async (dataXdr) =>
          [
            readEntry(xdr, dataXdr).contract,
            await decodeContractInstance(dataXdr),
          ] as const,
      ),
    ),
  );
}
