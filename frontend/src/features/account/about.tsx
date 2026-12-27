import {
  ChartNoAxesColumnIncreasing,
  Globe,
  KeyRound,
  ListOrdered,
  Lock,
  Rows3,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { Address } from "@/components/address";
import { Panel } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import { Row } from "@/features/entity-shell";
import { IssuerRules } from "@/features/issuer-rules";
import { isFixed, isLocked, issuerPowers, paymentRule } from "@/lib/account";
import type { AccountRecord } from "@/lib/horizon/client";
import type { MuxedAddress } from "@/lib/muxed";

/** Who makes a payment, where all signers count the same. */
function whoOf(needed: number, signers: number): string {
  if (needed === signers) {
    return signers === 2 ? "both of these" : `all ${signers} of these`;
  }
  return `${needed === 1 ? "one" : `any ${needed}`} of these ${signers}`;
}

function SigningRule({ account }: { account: AccountRecord }) {
  const rule = paymentRule(account);
  const signers = account.signers.filter(({ weight }) => weight > 0);
  if (isLocked(account)) {
    return (
      <span className="flex items-center gap-1.5">
        <Lock className="size-3.5 shrink-0" aria-hidden="true" />
        Nobody can sign for it, so its money is locked
      </span>
    );
  }
  if (rule.kind === "nobody") {
    return "Nobody can sign a payment now, but its signers can change that rule";
  }
  if (signers.length > 1) {
    return rule.kind === "count"
      ? `A payment needs ${whoOf(rule.needed, signers.length)} signers`
      : `A payment needs a weight of ${rule.needed} from these ${signers.length} signers`;
  }
  if (signers[0].key !== account.account_id) {
    return "Another key signs for it";
  }
  return isFixed(account)
    ? "Its own key signs its payments"
    : "Its own key signs everything";
}

/** Who an account says it is, who controls it, and its place in the ledger. */
export function About({
  account,
  muxed,
}: {
  account: AccountRecord;
  muxed?: MuxedAddress;
}) {
  const { thresholds, flags, home_domain: domain } = account;
  const hasRules = issuerPowers(flags).length > 0 || flags.auth_immutable;
  // the own key says nothing when it is the only one
  const signers = account.signers.filter(
    ({ key, weight }) =>
      weight > 0 && (account.signers.length > 1 || key !== account.account_id),
  );
  return (
    <Panel title="About this account">
      <dl>
        {muxed === undefined ? null : (
          <Row
            icon={Users}
            label="Shared account"
            hint="This is a muxed address: one ledger account shared by many users, told apart by a subaccount id. Balances and history belong to the account, not to the id."
          >
            <Address value={muxed.base} />{" "}
            <span className="text-muted-foreground">subaccount {muxed.id}</span>
          </Row>
        )}
        {domain ? (
          <Row
            icon={Globe}
            label="Home domain"
            hint="A domain the account names. Anyone can write any domain here, and a wallet app may add its own for its users. It counts only if the stellar.toml on that domain lists this account."
          >
            <UntrustedText value={domain} maxLength={64} />
            <span className="block text-muted-foreground">
              set by the account itself, not proof of who owns it
            </span>
          </Row>
        ) : null}
        <Row
          icon={KeyRound}
          label="Who signs"
          hint="Every signer has a weight, and a transaction needs enough of it. That way one account can belong to several people, or be locked for good."
        >
          <SigningRule account={account} />
          {isFixed(account) && !isLocked(account) ? (
            <span className="block text-muted-foreground">
              nobody can change who signs any more, or close it
            </span>
          ) : null}
          {signers.length === 0 ? null : (
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {signers.map((signer) => (
                <li
                  key={signer.key}
                  className="flex flex-wrap items-baseline gap-x-2"
                >
                  <Address value={signer.key} />
                  <span className="text-muted-foreground">
                    weight {signer.weight}
                    {signer.type === "ed25519_public_key" ? null : (
                      <>
                        ,{" "}
                        <UntrustedText
                          value={signer.type.replaceAll("_", " ")}
                          maxLength={32}
                        />
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Row>
        {hasRules ? (
          <Row
            icon={SlidersHorizontal}
            label="As an issuer"
            hint="Rules this account set for the tokens it issues. They apply to everybody who holds one of them."
          >
            <IssuerRules flags={flags} />
          </Row>
        ) : null}
        <Row
          icon={ChartNoAxesColumnIncreasing}
          label="Thresholds"
          hint="The signature weight an operation needs, by category. A transaction is rejected unless its signatures add up to the threshold it falls under."
        >
          <span className="font-mono">
            {thresholds.low_threshold} low, {thresholds.med_threshold} medium,{" "}
            {thresholds.high_threshold} high
          </span>
        </Row>
        <Row
          icon={ListOrdered}
          label="Sequence"
          hint="The number of the last transaction this account submitted; the next one must use the number after it."
        >
          <UntrustedText
            value={account.sequence}
            maxLength={24}
            className="font-mono"
          />
        </Row>
        <Row
          icon={Rows3}
          label="Subentries"
          hint="Trustlines, offers, signers, and data entries. Each one locks 0.5 XLM of reserve."
        >
          {account.subentry_count}
        </Row>
      </dl>
    </Panel>
  );
}

const PRINTABLE = /^[\x20-\x7e]+$/;

/** Data entries are bytes, but nearly always somebody's text. */
function readable(base64: string): string | undefined {
  try {
    const text = atob(base64);
    return PRINTABLE.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

export function DataEntries({ entries }: { entries: [string, string][] }) {
  return entries.length === 0 ? null : (
    <Panel
      title="Data entries"
      hint="Notes this account keeps in the ledger. It can write anything here."
    >
      <dl>
        {entries.map(([name, value]) => {
          const text = readable(value);
          return (
            <Row
              key={name}
              label={<UntrustedText value={name} maxLength={64} />}
            >
              <UntrustedText
                value={text ?? value}
                maxLength={96}
                className="break-all font-mono"
              />
              {text === undefined ? (
                <span className="text-muted-foreground"> (base64)</span>
              ) : null}
            </Row>
          );
        })}
      </dl>
    </Panel>
  );
}
