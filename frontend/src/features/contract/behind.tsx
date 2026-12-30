import type { ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Check, KeyRound, Quote } from "lucide-react";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { TryAgain } from "@/components/explanation";
import { GithubIcon, TokenIcon } from "@/components/icons";
import { OutsideLink } from "@/components/outside-link";
import { Panel } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import { HistoryLink } from "@/features/contract/history-link";
import { CodeChangedRow, MadeByRow } from "@/features/contract/life-rows";
import { Row, ValueBar } from "@/features/entity-shell";
import { whoSigns } from "@/lib/account";
import type { ContractExecutable } from "@/lib/contract";
import type { InCharge } from "@/lib/contract-admin";
import type { ContractNotes } from "@/lib/contract-notes";
import { UpstreamError } from "@/lib/failover";
import type { BuildProof } from "@/lib/github/build-proof";
import { NotFoundError, type AssetRef } from "@/lib/horizon/client";
import { indexerAvailable } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import { accountQuery, type ContractInstanceDetails } from "@/lib/queries";

/** What to know about the answer above it. */
function Below({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return <div className={`text-muted-foreground ${className}`}>{children}</div>;
}

function Signers({ address }: { address: string }) {
  const account = useQuery(accountQuery(ACTIVE_NETWORK, address));
  if (account.isPending) {
    return <ValueBar className="h-4 w-48 max-w-full" />;
  }
  if (account.isSuccess) {
    return whoSigns(account.data);
  }
  return account.error instanceof NotFoundError ? (
    "this account does not exist now"
  ) : (
    <>
      <span role="status">Could not load who signs.</span>{" "}
      <TryAgain query={account} />
    </>
  );
}

function InChargeRow({
  inCharge: { role, address },
  isOfToken,
}: {
  inCharge: InCharge;
  isOfToken: boolean;
}) {
  return (
    <Row
      icon={KeyRound}
      label={role}
      hint={
        isOfToken
          ? "The address that can make more of this token through this contract."
          : `The address that this contract keeps as its ${role.toLowerCase()}. What it may do there is up to the code.`
      }
    >
      <Address value={address} />
      <Below className="min-h-[1lh]">
        {address.startsWith("G") ? (
          <Signers address={address} />
        ) : (
          "a contract, so its own rules decide"
        )}
      </Below>
    </Row>
  );
}

function Built({ commit, ownSteps }: Extract<BuildProof, { kind: "built" }>) {
  // on the baseline, another font can make the line higher
  const at = <span className="align-top font-mono">{commit.slice(0, 7)}</span>;
  return ownSteps === undefined ? (
    <>
      <span className="text-emerald-800 dark:text-emerald-400">
        <Check
          className="me-1 inline size-4 -translate-y-px"
          aria-hidden="true"
        />
        GitHub built exactly this code from it
      </span>
      , at commit {at}
    </>
  ) : (
    <>
      GitHub built this code at commit {at}, but its author wrote{" "}
      <OutsideLink href={ownSteps}>the build steps</OutsideLink>.
    </>
  );
}

function Proof({ query }: { query: UseQueryResult<BuildProof> }) {
  if (query.isPending) {
    return <ValueBar className="h-4 w-full max-w-64" />;
  }
  switch (query.data?.kind) {
    case "built":
      return <Built {...query.data} />;
    case "none":
      return "Only its author says so. GitHub has no record of a build.";
    case "unclear":
      return "GitHub has a record of a build that could not be checked here.";
  }
  // too many questions from one connection in an hour
  const isRefused =
    query.error instanceof UpstreamError &&
    [403, 429].includes(query.error.status ?? 0);
  return (
    <>
      <span role="status">
        Not checked, because GitHub{" "}
        {isRefused ? "refuses to answer for now" : "did not answer"}.
      </span>{" "}
      <TryAgain query={query} />
    </>
  );
}

function SourceRow({
  repository,
  proof,
}: {
  repository: string;
  proof: UseQueryResult<BuildProof>;
}) {
  const place = `https://github.com/${repository}`;
  return (
    <Row icon={GithubIcon} label="Source code">
      <OutsideLink
        href={
          proof.data?.kind === "built"
            ? `${place}/tree/${proof.data.commit}`
            : place
        }
      >
        <UntrustedText value={repository} maxLength={80} />
      </OutsideLink>
      <Below className="min-h-[2lh] @2xl:min-h-[1lh]">
        <Proof query={proof} />
      </Below>
    </Row>
  );
}

/** Whose a contract is, as far as it says that itself or somebody proves it. */
export function Behind({
  contractId,
  data,
  executable,
  token,
  inCharge,
  notes: { repository, title, description },
  proof,
}: {
  contractId: string;
  data: ContractInstanceDetails;
  executable: ContractExecutable;
  /** what it stands for, when it is the contract of a token */
  token?: AssetRef;
  inCharge?: InCharge;
  notes: ContractNotes;
  proof: UseQueryResult<BuildProof>;
}) {
  const words = [title, description].filter((part) => part !== undefined);
  const hasHistory = indexerAvailable(ACTIVE_NETWORK);
  const life = { contractId, data };
  return (
    <Panel
      title="Who is behind it"
      action={hasHistory ? <HistoryLink>Full history</HistoryLink> : null}
    >
      <dl>
        {hasHistory ? (
          <MadeByRow isOfToken={executable.kind === "stellarAsset"} {...life} />
        ) : null}
        {token === undefined ? null : (
          <Row icon={TokenIcon} label="Token">
            <AssetLink {...token} />
            <Below className="text-pretty">
              other contracts hold and move it through this one
            </Below>
          </Row>
        )}
        {inCharge === undefined ? null : (
          <InChargeRow inCharge={inCharge} isOfToken={token !== undefined} />
        )}
        {hasHistory ? (
          <CodeChangedRow executable={executable} {...life} />
        ) : null}
        {repository === undefined ? null : (
          <SourceRow repository={repository} proof={proof} />
        )}
        {words.length === 0 ? null : (
          <Row icon={Quote} label="Its author says">
            <UntrustedText value={words.join(". ")} maxLength={300} />
          </Row>
        )}
      </dl>
    </Panel>
  );
}
