import type { UseQueryResult } from "@tanstack/react-query";
import {
  Clock,
  CodeXml,
  History,
  KeyRound,
  Maximize,
  Package,
  Rows3,
  Tag,
} from "lucide-react";
import { Link } from "react-router";
import { Address } from "@/components/address";
import { NoValue } from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { SignatureTag } from "@/components/signature-tag";
import { UntrustedText } from "@/components/untrusted-text";
import { Row, ValueBar } from "@/features/entity-shell";
import type { ContractExecutable, ContractInstance } from "@/lib/contract";
import { contractLife } from "@/lib/contract-life";
import { formatSpan } from "@/lib/flow/text";
import { formatAmount, truncateMiddle } from "@/lib/format";
import { appPath } from "@/lib/network";
import type {
  ContractCodeDetails,
  ContractInstanceDetails,
} from "@/lib/queries";

function LedgerLink({ sequence }: { sequence: number }) {
  return (
    <Link
      to={appPath(`/ledger/${sequence}`)}
      className="font-mono text-link transition-colors hover:text-link-hover"
    >
      {sequence.toLocaleString("en-US")}
    </Link>
  );
}

function CodeRow({ executable }: { executable: ContractExecutable }) {
  return (
    <Row
      icon={CodeXml}
      label="Runs"
      hint="A contract brings its own code, uses the code that another contract keeps, or is the one that the network gives every token."
    >
      {executable.kind === "stellarAsset" ? (
        "the Stellar Asset Contract built into the network"
      ) : (
        <>
          {executable.lender === undefined ? (
            "its own WebAssembly code"
          ) : (
            <>
              WebAssembly code that another contract keeps:{" "}
              <Address value={executable.lender} />
            </>
          )}{" "}
          <span className="block font-mono text-muted-foreground">
            {truncateMiddle(executable.wasmHash, 8)}
          </span>
        </>
      )}
    </Row>
  );
}

function SizeRow({ code }: { code: UseQueryResult<ContractCodeDetails> }) {
  return (
    <Row icon={Maximize} label="Code size">
      {code.isPending ? (
        <ValueBar className="w-20" />
      ) : code.isError ? (
        <PartNotLoaded what="its code" query={code} />
      ) : code.data.code === undefined ? (
        <NoValue />
      ) : (
        `${formatAmount(String(code.data.code.wasmBytes.length), 0)} B`
      )}
    </Row>
  );
}

const LIFE_HINT =
  "A contract pays to be kept ready. When that runs out it is archived, not gone: it can be brought back, and anybody can pay to keep it for longer.";

function LifeRow({
  data: { liveUntilLedgerSeq: liveUntil, latestLedger },
}: {
  data: ContractInstanceDetails;
}) {
  if (liveUntil === undefined) {
    return null;
  }
  const left = contractLife(liveUntil, latestLedger);
  return left === null ? (
    <Row icon={Clock} label="State" hint={LIFE_HINT}>
      Archived
    </Row>
  ) : (
    <Row icon={Clock} label="Stays active for" hint={LIFE_HINT}>
      ~{formatSpan(left)}{" "}
      <span className="text-muted-foreground">
        until ledger <LedgerLink sequence={liveUntil} />
      </span>
    </Row>
  );
}

/** How a contract runs, and how long the ledger keeps it ready. */
export function AboutContract({
  instance: { executable, storage },
  data,
  code,
}: {
  instance: ContractInstance;
  data: ContractInstanceDetails;
  code: UseQueryResult<ContractCodeDetails>;
}) {
  const { version, sdk } = code.data?.notes ?? {};
  const checks = code.data?.checks ?? [];
  const { lastModifiedLedgerSeq: lastModified } = data;
  return (
    <Panel title="About this contract">
      <dl>
        <CodeRow executable={executable} />
        {executable.kind === "wasm" ? <SizeRow code={code} /> : null}
        {version === undefined ? null : (
          <Row icon={Tag} label="Version" hint="The one its author gave it.">
            <UntrustedText value={version} maxLength={32} />
          </Row>
        )}
        {sdk === undefined ? null : (
          <Row icon={Package} label="Built with">
            Soroban SDK <UntrustedText value={sdk} maxLength={32} />
          </Row>
        )}
        {checks.length === 0 ? null : (
          <Row
            icon={KeyRound}
            label="Can check signatures"
            hint="The kinds that its own code can check. ML-DSA is the one designed to resist quantum computers. A smart account can also leave this to another contract, which is then not shown here."
          >
            <span className="flex flex-wrap gap-1.5">
              {checks.map((kind) => (
                <SignatureTag key={kind} kind={kind} />
              ))}
            </span>
          </Row>
        )}
        <Row
          icon={Rows3}
          label="Instance storage"
          hint="What the contract keeps right next to itself. It can keep more under other keys, which are not counted here."
        >
          {storage.length === 1 ? "1 entry" : `${storage.length} entries`}
        </Row>
        <LifeRow data={data} />
        {lastModified === undefined ? null : (
          <Row
            icon={History}
            label="Last updated ledger"
            hint="When the contract itself was last written: when it was made, upgraded, or changed what it keeps next to itself."
          >
            <LedgerLink sequence={lastModified} />
          </Row>
        )}
      </dl>
    </Panel>
  );
}
