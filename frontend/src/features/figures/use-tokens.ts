import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { formatKept, tokensIn } from "@/lib/figures";
import { tokenDetailsQuery } from "@/lib/history-queries";
import type { TokenDetails } from "@/lib/holdings";
import type { Figures } from "@/lib/indexer/figures";
import { ACTIVE_NETWORK } from "@/lib/network";

/** What is known of the tokens that some figures are about. */
export type Tokens = UseQueryResult<Map<string, TokenDetails>>;

export function useTokensOf(figures: Figures[]): Tokens {
  const tokens = tokensIn(figures);
  return useQuery({
    ...tokenDetailsQuery(ACTIVE_NETWORK, tokens),
    enabled: tokens.length > 0,
  });
}

/** How many digits of a token stand behind its point, as far as that is known. */
export function decimalsOf(
  token: string | undefined,
  { data }: Tokens,
): number | undefined {
  return token === undefined
    ? undefined
    : (data?.get(token)?.decimals ?? undefined);
}

/** A number of a token, in the units that people count it in. */
export function amountText(
  amount: bigint,
  token: string | undefined,
  tokens: Tokens,
): string | undefined {
  const decimals = decimalsOf(token, tokens);
  return decimals === undefined ? undefined : formatKept(amount, decimals);
}
