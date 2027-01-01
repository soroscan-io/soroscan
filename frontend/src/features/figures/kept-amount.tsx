import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { NoValue } from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { ValueBar } from "@/features/entity-shell";
import { decimalsOf, type Tokens } from "@/features/figures/use-tokens";
import { formatKept, formatShort } from "@/lib/figures";
import { formatAmount } from "@/lib/format";

/** Which token it is; one with code of its own goes by its address alone. */
export function TokenName({
  token,
  tokens,
  hasOrigin = false,
}: {
  token: string;
  tokens: Tokens;
  /** says whose it is too, where there is room for that */
  hasOrigin?: boolean;
}) {
  const asset = tokens.data?.get(token)?.asset;
  // an address that turns into a name would look like another token
  if (tokens.isLoading) {
    return <ValueBar className="h-4 w-14" />;
  }
  return asset === undefined ? (
    <Address value={token} byName />
  ) : (
    <AssetLink {...asset} showDomain={hasOrigin} className="w-fit" />
  );
}

/** How much of a token, with nothing to read as long as its units are unknown. */
export function KeptAmount({
  amount,
  token,
  tokens,
  isShort = false,
}: {
  amount: bigint;
  token?: string;
  tokens: Tokens;
  /** in few digits, where what it is worth stands beside it */
  isShort?: boolean;
}) {
  const decimals = decimalsOf(token, tokens);
  if (decimals !== undefined) {
    const exact = formatAmount(String(amount), decimals);
    const text = (isShort ? formatShort : formatKept)(amount, decimals);
    return (
      <span
        className="font-mono wrap-anywhere"
        title={text === exact ? undefined : exact}
      >
        {text}
      </span>
    );
  }
  if (token !== undefined && tokens.isPending) {
    return <ValueBar className="h-4 w-20 stacked:w-12" />;
  }
  if (token !== undefined && tokens.isError) {
    return <NoValue />;
  }
  return (
    <span>
      <span className="font-mono wrap-anywhere">{formatKept(amount, 0)}</span>{" "}
      <span className="font-sans text-xs font-normal text-muted-foreground">
        smallest units
      </span>
    </span>
  );
}

export function TokensNotLoaded({ tokens }: { tokens: Tokens }) {
  return tokens.isError ? (
    <PartNotLoaded what="which tokens these are" query={tokens} />
  ) : null;
}
