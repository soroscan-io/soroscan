import {
  encodeArray,
  encodeBytes,
  LedgerEntryChange,
  type DecoratedSignature,
  type Memo,
  type TransactionMeta,
} from "@stellar/stellar-sdk/xdr";
import {
  hasSucceeded,
  innerTransaction,
  senderOf,
  type AppliedTransaction,
} from "@/lib/archive/applied";
import { baseAccount } from "@/lib/archive/values";
import type { TxDetailRecord, TxRecord } from "@/lib/horizon/client";

// the first version of the network that takes off what a fee bump got back
const NET_FEES_SINCE = 21;

/** What came back to the one who paid, once it was known what was used. */
function refundIn(meta: TransactionMeta): bigint {
  const changes =
    meta.type === "v4"
      ? meta.v4.txChangesAfter
      : meta.type === "v3"
        ? meta.v3.txChangesAfter
        : [];
  let refund = 0n;
  for (const change of changes) {
    if (change.type === "ledgerEntryState") {
      const { data } = change.state;
      refund -= data.type === "account" ? data.account.balance : 0n;
    } else if (change.type === "ledgerEntryUpdated") {
      const { data } = change.updated;
      refund += data.type === "account" ? data.account.balance : 0n;
    }
  }
  return refund;
}

/** What a transaction cost in the end. */
export function feePaid({
  protocol,
  envelope,
  result,
  meta,
}: AppliedTransaction): bigint {
  const isNet =
    protocol >= NET_FEES_SINCE || envelope.type !== "envelopeTypeTxFeeBump";
  return isNet ? result.feeCharged : result.feeCharged - refundIn(meta);
}

/** As much as a list says about a transaction. */
export function transactionSummary(transaction: AppliedTransaction): TxRecord {
  const inner = innerTransaction(transaction.envelope);
  return {
    hash: transaction.hash,
    paging_token: String(transaction.id),
    successful: hasSucceeded(transaction),
    source_account: senderOf(inner),
    operation_count: inner.operations.length,
    created_at: transaction.closedAt,
    fee_charged: String(feePaid(transaction)),
  };
}

function memoFields(memo: Memo): Pick<TxDetailRecord, "memo" | "memo_type"> {
  switch (memo.type) {
    case "memoNone":
      return { memo_type: "none" };
    case "memoText":
      return {
        memo_type: "text",
        memo: String(memo.text).replaceAll("\0", ""),
      };
    case "memoId":
      return { memo_type: "id", memo: String(memo.id) };
    case "memoHash":
      return {
        memo_type: "hash",
        memo: encodeBytes(memo.hash.value, "base64"),
      };
    case "memoReturn":
      return {
        memo_type: "return",
        memo: encodeBytes(memo.retHash.value, "base64"),
      };
  }
}

function signatureTexts(signatures: DecoratedSignature[]): string[] {
  return signatures.map(({ signature }) =>
    encodeBytes(signature.value, "base64"),
  );
}

type FeeFields = Pick<
  TxDetailRecord,
  | "max_fee"
  | "fee_account"
  | "signatures"
  | "fee_bump_transaction"
  | "inner_transaction"
>;

/** Who pays at most what, and who signed that. */
function feeFields(
  { envelope }: AppliedTransaction,
  isInner: boolean,
): FeeFields {
  switch (envelope.type) {
    case "envelopeTypeTxV0":
    case "envelopeTypeTx": {
      const { tx, signatures } =
        envelope.type === "envelopeTypeTx" ? envelope.v1 : envelope.v0;
      return {
        max_fee: String(tx.fee),
        fee_account: senderOf(tx),
        signatures: signatureTexts(signatures),
      };
    }
    case "envelopeTypeTxFeeBump": {
      const { tx, signatures } = envelope.feeBump;
      const outer = signatureTexts(signatures);
      const inner = signatureTexts(tx.innerTx.v1.signatures);
      return {
        max_fee: String(tx.fee),
        fee_account: baseAccount(tx.feeSource),
        signatures: isInner ? inner : outer,
        fee_bump_transaction: { signatures: outer },
        inner_transaction: { signatures: inner },
      };
    }
  }
}

/** A transaction as its page reads it, under the hash it was asked by. */
export function transactionRecord(
  transaction: AppliedTransaction,
  hash: string,
): TxDetailRecord {
  const { ledger, envelope, result, feeChanges } = transaction;
  const { seqNum, memo } = innerTransaction(envelope);
  return {
    ...transactionSummary(transaction),
    hash,
    ledger,
    source_account_sequence: String(seqNum),
    ...memoFields(memo),
    ...feeFields(transaction, hash !== transaction.hash),
    envelope_xdr: envelope.toXdr("base64"),
    result_xdr: result.toXdr("base64"),
    fee_meta_xdr: encodeArray(LedgerEntryChange, feeChanges, "base64"),
  };
}
