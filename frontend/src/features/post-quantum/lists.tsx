import type { ReactNode } from "react";
import { Address } from "@/components/address";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  StackedWord,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import { FunctionChip } from "@/components/op-tag";
import { Panel } from "@/components/panel";
import { ShowRest } from "@/components/show-more";
import { SignatureTag } from "@/components/signature-tag";
import { When, WhenSwitch } from "@/components/when";
import type {
  PostQuantumAccount,
  PostQuantumContract,
  PostQuantumSignature,
} from "@/lib/indexer/client";
import type { PostQuantumKind } from "@/lib/signature-kinds";
import { useShortList } from "@/lib/use-short-list";

const AT_ONCE = 25;

const ACCOUNT_COLUMNS: Column[] = [
  { label: "Smart account" },
  { label: "Signed with", below: true },
  { label: "Signatures", numeric: true, tight: true },
  { label: "Last signed", numeric: true, tight: true, className: "min-w-32" },
];

const CONTRACT_COLUMNS: Column[] = [
  { label: "Contract" },
  { label: "Can check", below: true },
  { label: "Since", numeric: true, tight: true, className: "min-w-32" },
];

// both stand beside each other below the rest of a stacked row
const SHARED_LINE = "stacked:order-last stacked:pt-3";

const SIGNATURE_COLUMNS: Column[] = [
  { label: "Signature", tight: true },
  { label: "Signed by", below: true },
  { label: "Function", className: SHARED_LINE },
  { label: "Transaction", className: SHARED_LINE },
  { label: "Age", title: <WhenSwitch />, numeric: true, tight: true },
];

interface ListProps {
  title: ReactNode;
  hint: string;
  /** what stands at the far end of the title */
  action?: ReactNode;
}

function Kinds({ kinds }: { kinds: PostQuantumKind[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {kinds.map((kind) => (
        <SignatureTag key={kind} kind={kind} />
      ))}
    </span>
  );
}

/** Smart accounts that signed so, whoever checked it for them. */
export function AccountList({
  title,
  hint,
  rows,
}: ListProps & {
  /** missing while they load */
  rows?: PostQuantumAccount[];
}) {
  const list = useShortList("accounts", {
    total: rows?.length ?? AT_ONCE,
    atFirst: AT_ONCE,
    atOnce: AT_ONCE * 2,
  });
  return (
    <Panel title={title} hint={hint}>
      {rows === undefined ? (
        <TableSkeleton columns={ACCOUNT_COLUMNS} rows={AT_ONCE} stacks />
      ) : (
        <DataTable columns={ACCOUNT_COLUMNS} stacks>
          {rows.slice(0, list.shown).map((row, index) => (
            <DataRow key={row.account} ref={list.refOf(index)}>
              <DataCell>
                <Address value={row.account} byName />
              </DataCell>
              <DataCell below>
                <Kinds kinds={row.kinds} />
              </DataCell>
              <DataCell numeric tight>
                <span className="font-mono">
                  {row.signatures.toLocaleString("en-US")}
                </span>
                <StackedWord>
                  {row.signatures === 1 ? " signature" : " signatures"}
                </StackedWord>
              </DataCell>
              <DataCell numeric tight className="stacked:hidden">
                <When at={row.lastSignedAt} />
              </DataCell>
            </DataRow>
          ))}
        </DataTable>
      )}
      <ShowRest list={list} />
    </Panel>
  );
}

/** Contracts whose code can check such signatures, used or not. */
export function ContractList({
  title,
  hint,
  rows,
}: ListProps & {
  /** missing while they load */
  rows?: PostQuantumContract[];
}) {
  const list = useShortList("contracts", {
    total: rows?.length ?? AT_ONCE,
    atFirst: AT_ONCE,
    atOnce: AT_ONCE * 2,
  });
  return (
    <Panel title={title} hint={hint}>
      {rows === undefined ? (
        <TableSkeleton columns={CONTRACT_COLUMNS} rows={AT_ONCE} stacks />
      ) : (
        <DataTable columns={CONTRACT_COLUMNS} stacks>
          {rows.slice(0, list.shown).map((row, index) => (
            <DataRow key={row.contract} ref={list.refOf(index)}>
              <DataCell>
                <Address value={row.contract} byName />
              </DataCell>
              <DataCell below>
                <Kinds kinds={row.kinds} />
              </DataCell>
              <DataCell numeric tight>
                <When at={row.since} />
              </DataCell>
            </DataRow>
          ))}
        </DataTable>
      )}
      <ShowRest list={list} />
    </Panel>
  );
}

/** The signatures themselves, each with the transaction it was made for. */
export function SignatureList({
  title,
  hint,
  action,
  about,
  rows,
  atFirst = AT_ONCE,
}: ListProps & {
  /** missing while they load */
  rows?: PostQuantumSignature[];
  /** a sentence below the title */
  about?: ReactNode;
  /** how many are shown until somebody asks for more */
  atFirst?: number;
}) {
  const list = useShortList("signatures", {
    total: rows?.length ?? atFirst,
    atFirst,
    atOnce: AT_ONCE * 2,
  });
  return (
    <Panel title={title} hint={hint} action={action}>
      {about === undefined ? null : (
        <div className="-mt-1.5 pb-4 text-pretty text-muted-foreground">
          {about}
        </div>
      )}
      {rows === undefined ? (
        <TableSkeleton columns={SIGNATURE_COLUMNS} rows={atFirst} stacks />
      ) : (
        <DataTable columns={SIGNATURE_COLUMNS} stacks>
          {rows.slice(0, list.shown).map((row, index) => (
            // one transaction can carry several
            <DataRow key={`${row.txHash}-${index}`} ref={list.refOf(index)}>
              <DataCell tight>
                <SignatureTag kind={row.kind} />
              </DataCell>
              <DataCell below>
                <Address value={row.account} byName />
              </DataCell>
              <DataCell className={SHARED_LINE}>
                {row.functionName === undefined ? (
                  <NoValue />
                ) : (
                  <FunctionChip name={row.functionName} />
                )}
              </DataCell>
              <DataCell className={SHARED_LINE}>
                <Address value={row.txHash} byKind />
              </DataCell>
              <DataCell numeric tight>
                <When at={row.closedAt} />
              </DataCell>
            </DataRow>
          ))}
        </DataTable>
      )}
      <ShowRest list={list} />
    </Panel>
  );
}
