import { useQuery } from "@tanstack/react-query";
import type { ContractInstance, ContractInterfaceInfo } from "@/lib/contract";
import { questionIn, stateOf, type ContractState } from "@/lib/contract-state";
import { ACTIVE_NETWORK } from "@/lib/network";
import { answeredStateQuery } from "@/lib/state-queries";

/**
 * Whether a contract is stopped: by what it keeps, or else by its own answer
 * if its code has the question for it. Undefined when it says neither.
 */
export function useContractState(
  contract: string,
  instance?: ContractInstance,
  code?: ContractInterfaceInfo,
): ContractState | undefined {
  const kept = instance && stateOf(instance);
  const { data } = useQuery(
    answeredStateQuery(
      ACTIVE_NETWORK,
      contract,
      kept === undefined ? questionIn(code) : undefined,
    ),
  );
  return kept ?? data ?? undefined;
}
