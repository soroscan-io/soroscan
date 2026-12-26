import type { ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Address } from "@/components/address";
import { ScValView } from "@/components/scval-view";
import { UntrustedText } from "@/components/untrusted-text";
import { ValueBar } from "@/features/entity-shell";
import {
  hostErrorCode,
  hostReason,
  operationReason,
  protocolCode,
  transactionReason,
  wordsOf,
} from "@/lib/failure-text";
import type { TxDetailRecord } from "@/lib/horizon/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  contractErrorQuery,
  type NamedContractError,
  type SorobanDetails,
} from "@/lib/queries";
import type { FailedOperation, HostError, TxFailure } from "@/lib/tx-failure";

function ContractReason({
  code,
  named,
}: {
  code: string;
  named: NamedContractError | null | undefined;
}) {
  if (named?.reason !== undefined) {
    return `A token contract stopped it. ${named.reason}`;
  }
  if (!named) {
    return `The contract stopped it with its own error, number ${code}. Only the contract's authors can say what that number means.`;
  }
  return (
    <>
      The contract stopped it with its own error:{" "}
      <UntrustedText value={wordsOf(named.name)} className="font-medium" />.
      {named.doc === undefined ? null : (
        <>
          {" "}
          <UntrustedText value={named.doc} maxLength={240} />
        </>
      )}
    </>
  );
}

/** The host's own words, for readers who debug contracts. */
function HostMessage({ error }: { error: HostError }) {
  if (error.message === "" || error.message.startsWith("failing with")) {
    return null; // it only repeats that the contract raised an error
  }
  return (
    <p className="wrap-break-word font-mono text-muted-foreground">
      <UntrustedText value={error.message} />
      {error.args.map((arg, index) => (
        <span key={index}>
          {index === 0 ? ": " : ", "}
          <ScValView value={arg} />
        </span>
      ))}
    </p>
  );
}

function OtherFailures({
  failure,
  operationCount,
  onShowOperations,
}: {
  failure: TxFailure;
  operationCount: number;
  onShowOperations: () => void;
}) {
  const [first, ...others] = failure.operations;
  if (first === undefined || operationCount === 1) {
    return null;
  }
  return (
    <p className="mt-1">
      This was operation {first.index + 1} of {operationCount}.
      {others.length === 0 ? null : (
        <>
          {" "}
          {others.length} {others.length === 1 ? "other was" : "others were"}{" "}
          refused too.
        </>
      )}{" "}
      <button
        type="button"
        onClick={onShowOperations}
        className="text-link transition-colors hover:text-link-hover"
      >
        See all operations
      </button>
    </p>
  );
}

// the two outcomes that only say a contract call ended early; what ended it
// is in the diagnostic events
const ENDED_BY_HOST = ["trapped", "resource_limit_exceeded"];

/** Says in plain words why a transaction failed, above its details. */
export function FailureBanner({
  tx,
  failure,
  soroban,
  onShowOperations,
}: {
  tx: TxDetailRecord;
  failure: UseQueryResult<TxFailure | null>;
  soroban: UseQueryResult<SorobanDetails>;
  onShowOperations: () => void;
}) {
  const refused = failure.data?.operations[0];
  const endedByHost =
    refused?.type === "invoke_host_function" &&
    ENDED_BY_HOST.includes(refused.code);
  const error = endedByHost
    ? (soroban.data?.lastError ?? undefined)
    : undefined;
  const raisedBy = error?.type === "contract" ? error.contract : undefined;
  const named = useQuery({
    ...contractErrorQuery(ACTIVE_NETWORK, raisedBy ?? "", error?.code ?? "", {
      hash: tx.hash,
      envelopeXdr: tx.envelope_xdr ?? "",
    }),
    enabled: raisedBy !== undefined && tx.envelope_xdr !== undefined,
  });

  let reason: ReactNode;
  if (
    failure.isLoading ||
    (endedByHost && soroban.isPending) ||
    named.isLoading
  ) {
    reason = <ValueBar className="w-full max-w-[32rem]" />;
  } else if (raisedBy !== undefined && error !== undefined) {
    reason = <ContractReason code={error.code} named={named.data} />;
  } else if (error !== undefined) {
    reason = hostReason(error);
  } else if (refused !== undefined) {
    reason = operationReason(refused);
  } else if (failure.data) {
    reason = transactionReason(failure.data);
  } else {
    reason = "The data providers did not return the reason.";
  }

  const codes = [
    refused === undefined
      ? failure.data
        ? protocolCode(undefined, failure.data.code)
        : undefined
      : protocolCode(refused.type, refused.code),
    error === undefined ? undefined : hostErrorCode(error),
    named.data ? named.data.name : undefined,
  ].filter((code) => code !== undefined);

  return (
    <section
      aria-label="Why it failed"
      // the muted grey is too faint on a tinted background
      className="mb-4 rounded-lg bg-red-500/10 px-4 py-3 [--muted-foreground:color-mix(in_oklab,var(--foreground)_70%,transparent)]"
    >
      <h2 className="font-medium text-red-700 dark:text-red-400">
        This transaction failed
      </h2>
      <div className="mt-1">{reason}</div>
      {failure.data ? (
        <OtherFailures
          failure={failure.data}
          operationCount={tx.operation_count}
          onShowOperations={onShowOperations}
        />
      ) : null}
      <p className="mt-1">
        Nothing it tried to do took effect, but the fee was still charged.
      </p>
      {codes.length === 0 ? null : (
        <div className="mt-2 flex flex-col gap-1">
          {raisedBy === undefined ? null : (
            <p className="flex flex-wrap items-center gap-x-2">
              <span className="text-muted-foreground">Raised by</span>
              <Address value={raisedBy} />
            </p>
          )}
          <p className="wrap-break-word font-mono text-muted-foreground">
            <UntrustedText value={codes.join(", ")} maxLength={200} />
          </p>
          {error === undefined ? null : <HostMessage error={error} />}
        </div>
      )}
    </section>
  );
}

/** What became of one operation of a failed transaction. */
export function OperationOutcome({
  index,
  failure,
}: {
  index: number;
  failure: TxFailure;
}) {
  const refused: FailedOperation | undefined = failure.operations.find(
    (operation) => operation.index === index,
  );
  return refused === undefined ? (
    <span className="text-muted-foreground">Undone with the rest</span>
  ) : (
    <span className="text-red-700 dark:text-red-400">
      {operationReason(refused)}
    </span>
  );
}
