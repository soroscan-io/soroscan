import { ContractName } from "@/features/figures/contract-name";
import { TokenName } from "@/features/figures/kept-amount";
import type { Tokens } from "@/features/figures/use-tokens";
import type { Division } from "@/lib/value";

/** A part by its name on a single line, which leads to its page. */
export function PartName({
  part,
  by,
  tokens,
}: {
  part: string;
  by: Division;
  tokens: Tokens;
}) {
  return by === "token" ? (
    <TokenName token={part} tokens={tokens} />
  ) : (
    <ContractName value={part} isOneLine />
  );
}
