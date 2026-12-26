import { issuerPowers } from "@/lib/account";
import type { AccountRecord } from "@/lib/horizon/client";
import { listOf } from "@/lib/token-check";

/** What an issuer can do to everybody who holds its tokens. */
export function IssuerRules({
  flags,
}: {
  flags: Partial<AccountRecord["flags"]>;
}) {
  const powers = issuerPowers(flags);
  return (
    <>
      {powers.length === 0
        ? "It cannot choose holders, freeze balances or take tokens back"
        : `It can ${listOf(powers)}`}
      {flags.auth_immutable ? (
        <span className="block text-muted-foreground">
          these rules can no longer change
        </span>
      ) : null}
    </>
  );
}
