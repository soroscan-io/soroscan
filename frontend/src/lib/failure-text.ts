import sentences from "@/lib/failure-reasons.json";
import type { FailedOperation, HostError, TxFailure } from "@/lib/tx-failure";

const IN_TRANSACTION: Record<string, string> = sentences.transaction;
const IN_OPERATION: Record<string, string> = sentences.operation;
// for an operation that gives a code another meaning than the others do
const IN_OPERATION_OF_TYPE: Record<string, string> = sentences.operationOfType;
// the errors shared by the contracts built into the network, of which the
// asset contracts are the ones people meet
const BUILT_IN: Record<string, { name: string; reason: string }> =
  sentences.builtIn;
const FROM_HOST: Record<string, string> = sentences.host;
const FROM_HOST_OF_TYPE: Record<string, string> = sentences.hostOfType;

// a passive offer reports its outcome as a sell offer does
function resultOwner(type: string): string {
  return type === "create_passive_sell_offer" ? "manage_sell_offer" : type;
}

/** Why the network refused one operation, in one or two sentences. */
export function operationReason({ type, code }: FailedOperation): string {
  return (
    (type === undefined
      ? undefined
      : IN_OPERATION_OF_TYPE[`${resultOwner(type)}:${code}`]) ??
    IN_OPERATION[code] ??
    sentences.unknown.operation
  );
}

/** Why the network refused the transaction as a whole. */
export function transactionReason(failure: TxFailure): string {
  return IN_TRANSACTION[failure.code] ?? sentences.unknown.transaction;
}

/** The result's name as the Stellar protocol and its docs spell it. */
export function protocolCode(type: string | undefined, code: string): string {
  if (type === undefined) {
    return code.replace(/^(tx|op)_(.+)$/, (_, prefix: string, rest: string) =>
      prefix.concat(rest.toUpperCase()),
    );
  }
  return `${resultOwner(type)}_${code}`.toUpperCase();
}

export function builtInError(code: string) {
  return BUILT_IN[code];
}

/** Why the host ended a contract call, for an error it raised itself. */
export function hostReason(error: HostError): string {
  // the host words some causes more exactly than its error code does
  return (
    sentences.hostMessage.find(({ starts }) => error.message.startsWith(starts))
      ?.reason ??
    FROM_HOST[`${error.type}:${error.code}`] ??
    FROM_HOST_OF_TYPE[error.type] ??
    sentences.unknown.host
  );
}

function pascalCase(name: string): string {
  return name.replace(/(?:^|_)([a-z])/g, (_, letter: string) =>
    letter.toUpperCase(),
  );
}

/** The error as Soroban tools print it, such as Error(Contract, #3). */
export function hostErrorCode({ type, code }: HostError): string {
  return `Error(${pascalCase(type)}, ${type === "contract" ? `#${code}` : pascalCase(code)})`;
}

/** A code identifier as words: "OutMinNotSatisfied" to "Out min not satisfied". */
export function wordsOf(name: string): string {
  const words = name
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
