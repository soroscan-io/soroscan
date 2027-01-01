/** What contracts that are not on the list call themselves, by their address. */
export type OwnNames = ReadonlyMap<string, string>;

const READABLE = /[^\s\p{C}]/u;

/** Those among some contracts that have anything to read as a name. */
export function ownNamesIn(
  contracts: { contract: string; name?: string }[],
): OwnNames {
  return new Map(
    contracts.flatMap(({ contract, name = "" }) =>
      READABLE.test(name) ? [[contract, name] as const] : [],
    ),
  );
}

/**
 * What swap pools hold, such as "XLM/USDC", by their address. One of which a
 * token goes by no name is not in it.
 */
export function pairsIn(
  pools: { contract: string; tokens: { asset: string }[] }[],
  codeOf: (token: string) => string | undefined,
): ReadonlyMap<string, string> {
  return new Map(
    pools.flatMap(({ contract, tokens }) => {
      const codes = tokens.flatMap(({ asset }) => codeOf(asset) ?? []);
      return codes.length > 1 && codes.length === tokens.length
        ? [[contract, codes.join("/")] as const]
        : [];
    }),
  );
}
