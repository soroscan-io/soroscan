import type { UseQueryResult } from "@tanstack/react-query";
import {
  Clock,
  CodeXml,
  History,
  Maximize,
  Package,
  Rows3,
  Tag,
} from "lucide-react";
import { Link } from "react-router";
import { AssetLink } from "@/components/asset-link";
import { NoValue } from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { GithubIcon, TokenIcon } from "@/components/icons";
import { Panel } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import { Row, ValueBar } from "@/features/entity-shell";
import { tokenOf, type ContractInstance } from "@/lib/contract";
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

function CodeRows({ code }: { code: UseQueryResult<ContractCodeDetails> }) {
  const { notes } = code.data ?? {};
  return (
    <>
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
      {notes?.repository === undefined ? null : (
        <Row
          icon={GithubIcon}
          label="Source code"
          hint="Where its author says the source is. Nothing here checks that this contract was built from it."
        >
          <a
            href={`https://github.com/${notes.repository}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-link transition-colors hover:text-link-hover"
          >
            <UntrustedText value={notes.repository} maxLength={80} />
          </a>
        </Row>
      )}
      {notes?.version === undefined ? null : (
        <Row icon={Tag} label="Version" hint="The one its author gave it.">
          <UntrustedText value={notes.version} maxLength={32} />
        </Row>
      )}
      {notes?.sdk === undefined ? null : (
        <Row icon={Package} label="Built with">
          Soroban SDK <UntrustedText value={notes.sdk} maxLength={32} />
        </Row>
      )}
    </>
  );
}

/** How a contract runs, and how long the ledger keeps it ready. */
export function AboutContract({
  instance,
  data: { lastModifiedLedgerSeq, liveUntilLedgerSeq },
  code,
}: {
  instance: ContractInstance;
  data: ContractInstanceDetails;
  code: UseQueryResult<ContractCodeDetails>;
}) {
  const { executable, storage } = instance;
  const token = tokenOf(instance);
  return (
    <Panel title="About this contract">
      <dl>
        <Row
          icon={CodeXml}
          label="Runs"
          hint="A contract either brings its own code, or it is the one the network gives every token."
        >
          {executable.kind === "wasm" ? (
            <>
              its own WebAssembly code{" "}
              <span className="block font-mono text-muted-foreground">
                {truncateMiddle(executable.wasmHash, 8)}
              </span>
            </>
          ) : (
            "the Stellar Asset Contract built into the network"
          )}
        </Row>
        {token === undefined ? null : (
          <Row icon={TokenIcon} label="Token">
            <AssetLink {...token} />
          </Row>
        )}
        {executable.kind === "wasm" ? <CodeRows code={code} /> : null}
        <Row
          icon={Rows3}
          label="Instance storage"
          hint="What the contract keeps right next to itself. It can keep more under other keys, which are not counted here."
        >
          {storage.length === 1 ? "1 entry" : `${storage.length} entries`}
        </Row>
        {liveUntilLedgerSeq ? (
          <Row
            icon={Clock}
            label="Live until ledger"
            hint="It is archived after this ledger, unless somebody pays to keep it for longer."
          >
            <LedgerLink sequence={liveUntilLedgerSeq} />
          </Row>
        ) : null}
        {lastModifiedLedgerSeq === undefined ? null : (
          <Row
            icon={History}
            label="Last updated ledger"
            hint="When the contract itself was last written: when it was made, upgraded, or changed what it keeps next to itself."
          >
            <LedgerLink sequence={lastModifiedLedgerSeq} />
          </Row>
        )}
      </dl>
    </Panel>
  );
}
