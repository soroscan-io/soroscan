import { assetCodeOf } from "@/lib/activity";
import { decimalToStroops } from "@/lib/format";
import type { OperationRecord } from "@/lib/horizon/client";

export interface Money {
  /** "XLM", or "CODE-ISSUER" the way asset pages are addressed */
  asset: string;
  stroops: bigint;
}

/** A moment: an operation by its id, and when its ledger closed. */
export interface Mark {
  id: string;
  at: string;
}

/** Money that moved from one address to another. */
export interface Transfer {
  /** the operation's id; ids grow over the whole network, so they order time */
  id: string;
  /** or its place in its ledger, where the hash is not known */
  txHash: string;
  at: string;
  from: string;
  to: string;
  sent: Money;
  /** another asset than `sent` when the payment converted it on the way */
  received: Money;
}

/** What a closed account still held, which only the result of its transaction says. */
export function mergedStroops(
  result: unknown,
  operationId: string,
): bigint | undefined {
  // an operation id ends in its place inside the transaction, from 1
  const index = Number(BigInt(operationId) & 0xfffn) - 1;
  const outcome = operationResults(result)[index] as
    { op_inner?: { account_merge?: { success?: unknown } } } | undefined;
  const held = outcome?.op_inner?.account_merge?.success;
  return typeof held === "string" ? BigInt(held) : undefined;
}

function operationResults(result: unknown): unknown[] {
  const outcome = (result as { result?: Record<string, unknown> } | undefined)
    ?.result;
  const inner = outcome?.tx_fee_bump_inner_success as
    { result?: unknown } | undefined;
  if (inner !== undefined) {
    return operationResults(inner.result);
  }
  return Array.isArray(outcome?.tx_success) ? outcome.tx_success : [];
}

// of an account, a contract or a liquidity pool
const ADDRESS = /^[GCL][A-Z2-7]{55}$/;

export function isAddress(value: string | undefined): value is string {
  return value !== undefined && ADDRESS.test(value);
}

type AssetFields = Pick<
  OperationRecord,
  "asset_type" | "asset_code" | "asset_issuer" | "amount"
>;

function moneyOf(fields: AssetFields): Money | undefined {
  const code = assetCodeOf(fields.asset_type, fields.asset_code);
  const stroops = decimalToStroops(fields.amount ?? "");
  if (code === undefined || stroops === undefined || stroops === 0n) {
    return undefined;
  }
  if (fields.asset_type === "native") {
    return { asset: code, stroops };
  }
  return isAddress(fields.asset_issuer)
    ? { asset: `${code}-${fields.asset_issuer}`, stroops }
    : undefined;
}

export function issuerOf(asset: string): string | undefined {
  return asset.split("-")[1];
}

/**
 * Who paid whom in one payment record. A contract call can hold several
 * transfers, and an account that converts its own money pays itself. Only the
 * record of a closed account does not say how much moved, so the caller adds
 * it as `merged`, in stroops.
 */
export function transfersOf(op: OperationRecord, merged?: bigint): Transfer[] {
  function transfer(
    from: string | undefined,
    to: string | undefined,
    received: Money | undefined,
    sent = received,
  ): Transfer[] {
    if (!isAddress(from) || !isAddress(to) || !sent || !received) {
      return [];
    }
    const { id, transaction_hash: txHash, created_at: at = "" } = op;
    return [{ id, txHash, at, from, to, sent, received }];
  }
  switch (op.type) {
    case "payment":
      return transfer(op.from, op.to, moneyOf(op));
    case "path_payment_strict_send":
    case "path_payment_strict_receive":
      return transfer(
        op.from,
        op.to,
        moneyOf(op),
        moneyOf({
          asset_type: op.source_asset_type,
          asset_code: op.source_asset_code,
          asset_issuer: op.source_asset_issuer,
          amount: op.source_amount,
        }),
      );
    case "create_account":
      return transfer(
        op.funder,
        op.account,
        moneyOf({ asset_type: "native", amount: op.starting_balance }),
      );
    case "account_merge":
      return transfer(
        op.account,
        op.into,
        // an account can be closed with nothing on it
        merged ? { asset: "XLM", stroops: merged } : undefined,
      );
    case "invoke_host_function":
      // new units come from the issuer and destroyed ones go back to it
      return (op.asset_balance_changes ?? []).flatMap((change) =>
        transfer(
          change.type === "mint" ? change.asset_issuer : change.from,
          change.type === "burn" || change.type === "clawback"
            ? change.asset_issuer
            : change.to,
          moneyOf(change),
        ),
      );
    default:
      return [];
  }
}
