import { decodeScAddress, decodeScVal, type ScDisplay } from "@/lib/scval";

/** An operation the network refused, by its place in the transaction. */
export interface FailedOperation {
  index: number;
  /** undefined when the operation was refused before its own checks ran */
  type?: string;
  /** the protocol's own name for the outcome, such as "underfunded" */
  code: string;
}

export interface TxFailure {
  /** the outcome of the transaction as a whole, such as "tx_failed" */
  code: string;
  operations: FailedOperation[];
}

/** The error that ended a contract call, as the host recorded it. */
export interface HostError {
  /** the contract that raised it; undefined when the host itself did */
  contract?: string;
  /** "contract" for a code the contract chose, otherwise the host subsystem */
  type: string;
  /** a number for a contract's own error, a name such as "exceeded_limit" */
  code: string;
  message: string;
  args: ScDisplay[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A union in SEP-51 JSON: its bare name, or its name keying the payload. */
function armOf(value: unknown): { name: string; payload?: unknown } {
  if (typeof value === "string") {
    return { name: value };
  }
  const entry = isRecord(value) ? Object.entries(value)[0] : undefined;
  return entry === undefined
    ? { name: "unknown" }
    : { name: entry[0], payload: entry[1] };
}

function failedOperationOf(
  result: unknown,
  index: number,
): FailedOperation | undefined {
  const outer = armOf(result);
  if (outer.name !== "op_inner") {
    return { index, code: outer.name };
  }
  const inner = armOf(outer.payload);
  const code = armOf(inner.payload).name;
  return code === "success" ? undefined : { index, type: inner.name, code };
}

/**
 * Which operations of a failed transaction were refused, and why. The
 * network runs every operation even after one is refused, so several can
 * be listed. Undefined for a success or for a result that cannot be read.
 */
export async function decodeTxFailure(
  resultXdr: string,
): Promise<TxFailure | undefined> {
  const xdr = await import("@stellar/stellar-sdk/xdr");
  try {
    const { result } = xdr.TransactionResult.fromXdr(
      resultXdr,
      "base64",
    ).toJson() as { result: unknown };
    let outcome = armOf(result);
    if (outcome.name === "tx_fee_bump_inner_failed") {
      const pair = outcome.payload as { result: { result: unknown } };
      outcome = armOf(pair.result.result);
    }
    if (/^tx(_fee_bump_inner)?_success$/.test(outcome.name)) {
      return undefined;
    }
    const results = Array.isArray(outcome.payload) ? outcome.payload : [];
    return {
      code: outcome.name,
      operations: results
        .map(failedOperationOf)
        .filter((operation) => operation !== undefined),
    };
  } catch {
    return undefined;
  }
}

// the host repeats an error in every frame it passes through on its way out,
// and once more, with nothing to add, when it ends the whole call
const PASSED_ON = /^(escalating error to |contract (try_)?call failed|$)/;

interface ErrorEvent {
  contractId: unknown;
  error: { type: string; code: string };
  data: ScDisplay | undefined;
}

function messageOf(data: ScDisplay | undefined): string {
  const first = data?.kind === "vec" ? data.items[0] : data;
  return first?.kind === "text" && first.type === "str" ? first.text : "";
}

/**
 * The error that ended a failed contract call, read from the diagnostic
 * events in its meta. An error a contract caught is in the same stream, so
 * the search runs backwards from the end, through the frames the last
 * error passed on its way out, to the place that raised it.
 */
export async function decodeHostError(
  resultMetaXdr: string,
): Promise<HostError | undefined> {
  const xdr = await import("@stellar/stellar-sdk/xdr");
  try {
    const meta = xdr.TransactionMeta.fromXdr(resultMetaXdr, "base64");
    const stream =
      meta.type === "v3"
        ? (meta.v3.sorobanMeta?.diagnosticEvents ?? [])
        : meta.type === "v4"
          ? meta.v4.diagnosticEvents
          : [];
    const errors: ErrorEvent[] = [];
    for (const { event } of stream) {
      if (event.type.name === "contract" || event.body.type !== "v0") {
        continue; // only the host's own events can be trusted to say "error"
      }
      const [label, value] = event.body.v0.topics;
      if (label?.type !== "scvSymbol" || value?.type !== "scvError") {
        continue;
      }
      const arm = armOf((value.toJson() as { error?: unknown }).error);
      errors.push({
        contractId: event.contractId,
        error: { type: arm.name, code: String(arm.payload) },
        data: decodeScVal(event.body.v0.data.toXdr("base64")),
      });
    }
    let at = errors.length - 1;
    while (at > 0 && PASSED_ON.test(messageOf(errors[at].data))) {
      at--;
    }
    const cause = errors[at];
    if (cause === undefined) {
      return undefined;
    }
    return {
      ...cause.error,
      contract:
        cause.contractId === null || cause.contractId === undefined
          ? undefined
          : decodeScAddress(
              xdr.ScVal.scvAddress(
                xdr.ScAddress.scAddressTypeContract(cause.contractId as never),
              ).toXdr("base64"),
            ),
      message: messageOf(cause.data),
      args: cause.data?.kind === "vec" ? cause.data.items.slice(1) : [],
    };
  } catch {
    return undefined;
  }
}
