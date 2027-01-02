import { createContext } from "react";
import type { ContractState } from "@/lib/contract-state";

/** What the contracts of a page say about being stopped. */
export const States = createContext<ReadonlyMap<string, ContractState>>(
  new Map(),
);
