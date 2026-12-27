import { useQuery } from "@tanstack/react-query";
import type { ContractExecutable } from "@/lib/contract";
import type { ContractNotes } from "@/lib/contract-notes";
import { buildProofQuery } from "@/lib/queries";

/** Asks GitHub about the repository that a contract names as its source. */
export function useBuildProof(
  executable: ContractExecutable,
  { repository }: ContractNotes = {},
) {
  const hash = executable.kind === "wasm" ? executable.wasmHash : "";
  return useQuery({
    ...buildProofQuery(repository ?? "", hash),
    enabled: repository !== undefined && hash !== "",
  });
}
