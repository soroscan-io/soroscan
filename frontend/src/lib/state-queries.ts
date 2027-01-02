import { queryOptions } from "@tanstack/react-query";
import { fetchInstances } from "@/lib/contract-entries";
import { stateFrom, stateOf, type ContractState } from "@/lib/contract-state";
import {
  fetchContractTransactions,
  indexerAvailable,
} from "@/lib/indexer/client";
import type { NetworkId } from "@/lib/network";
import { LEDGER_CLOSE_MS, refreshEvery } from "@/lib/queries";
import { askContract } from "@/lib/rpc/client";
import { decodeScVal } from "@/lib/scval";

const LIFE = {
  staleTime: LEDGER_CLOSE_MS,
  refetchInterval: refreshEvery(60_000, false),
};

interface Since {
  at: string;
  txHash: string;
}

const isOpen = (status: string) => status === "0" || status === "1";

/**
 * Since when a lending pool is in its state, null when that is not known. Only
 * a contract that runs the pool is searched: it is called rarely, while the
 * calls of the pool itself would take far too long to go through.
 */
export function sinceQuery(
  network: NetworkId,
  contract: string,
  { pool }: ContractState,
) {
  const { status = "0", runner = "" } = pool ?? {};
  return queryOptions({
    queryKey: [network, "indexer", "since", contract, runner, status],
    queryFn: async ({ signal }): Promise<Since | null> => {
      const { transactions } = await fetchContractTransactions(
        network,
        runner,
        { functionName: "set_status" },
        signal,
      );
      const newest = transactions.find(
        ({ args }) => Array.isArray(args) && args[0] === contract,
      );
      // a newer call that set something else was refused, or a rule came after
      return newest !== undefined &&
        Array.isArray(newest.args) &&
        String(newest.args[1]) === status
        ? { at: newest.closedAt, txHash: newest.txHash }
        : null;
    },
    enabled:
      !isOpen(status) && runner.startsWith("C") && indexerAvailable(network),
    // the index can still be behind the ledger that the state was read from
    staleTime: ({ state }) => (state.data ? Infinity : LIFE.staleTime),
  });
}

/** Whether some contracts are stopped. Those that do not say are left out. */
export function statesQuery(network: NetworkId, contracts: string[]) {
  return queryOptions({
    queryKey: [network, "rpc", "states", contracts],
    queryFn: async ({ signal }): Promise<Map<string, ContractState>> => {
      const instances = await fetchInstances(network, contracts, signal);
      return new Map(
        [...instances].flatMap(([contract, instance]) => {
          const state = instance && stateOf(instance);
          return state === undefined ? [] : [[contract, state] as const];
        }),
      );
    },
    enabled: contracts.length > 0,
    ...LIFE,
  });
}

/** The same by the answer of the contract itself, null when it gives none. */
export function answeredStateQuery(
  network: NetworkId,
  contract: string,
  question = "",
) {
  return queryOptions({
    queryKey: [network, "rpc", "contract", contract, "answer", question],
    queryFn: async ({ signal }): Promise<ContractState | null> => {
      const answer = await askContract(network, contract, question, signal);
      const value = answer === undefined ? undefined : decodeScVal(answer);
      return value?.kind === "text" && value.type === "bool"
        ? stateFrom(value.text === "true")
        : null;
    },
    enabled: question !== "",
    ...LIFE,
  });
}
