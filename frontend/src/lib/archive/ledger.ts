import {
  appliedTransactions,
  hasSucceeded,
  innerTransaction,
  isoTime,
  UnreadableLedgerError,
  type AppliedTransaction,
  type LedgerClose,
} from "@/lib/archive/applied";
import { lifeIn, type LedgerLife } from "@/lib/archive/contract-life";
import { effectRecords } from "@/lib/archive/effects";
import { operationRecords } from "@/lib/archive/operations";
import {
  feePaid,
  transactionRecord,
  transactionSummary,
} from "@/lib/archive/transaction";
import { amountText } from "@/lib/archive/values";
import { hexOf } from "@/lib/hex";
import type {
  EffectRecord,
  LedgerRecord,
  OperationRecord,
  TxDetailRecord,
} from "@/lib/horizon/client";

/** A transaction out of the archive, in the shapes that Horizon gives. */
export interface ArchivedTransaction {
  record: () => TxDetailRecord;
  operations: () => OperationRecord[];
  effects: () => EffectRecord[];
  metaXdr: () => string;
}

/** A whole ledger out of the archive, in the shapes that Horizon gives. */
export interface ArchivedLedger {
  record: LedgerRecord;
  /** all of them in order, each with the transaction it belongs to */
  operations: () => OperationRecord[];
  /** a fee bump is found by its own hash and by that of the one inside */
  find: (hash: string) => ArchivedTransaction | undefined;
  /** which transaction stands at a place, counted from 0 */
  hashAt: (place: number) => string | undefined;
  /** what it did to this contract itself, and not only inside it */
  lifeOf: (contractId: string) => LedgerLife;
}

function countOperations(transactions: AppliedTransaction[]): number {
  return transactions.reduce(
    (sum, { envelope }) => sum + innerTransaction(envelope).operations.length,
    0,
  );
}

function ledgerRecord(
  { ledgerHeader }: LedgerClose,
  transactions: AppliedTransaction[],
): LedgerRecord {
  const { hash, header } = ledgerHeader;
  const succeeded = transactions.filter(hasSucceeded);
  const fees = transactions.reduce((sum, own) => sum + feePaid(own), 0n);
  return {
    sequence: header.ledgerSeq,
    hash: hexOf(hash.value),
    prev_hash: hexOf(header.previousLedgerHash.value),
    paging_token: String(BigInt(header.ledgerSeq) << 32n),
    closed_at: isoTime(header.scpValue.closeTime),
    successful_transaction_count: succeeded.length,
    failed_transaction_count: transactions.length - succeeded.length,
    operation_count: countOperations(succeeded),
    tx_set_operation_count: countOperations(transactions),
    protocol_version: header.ledgerVersion,
    total_coins: amountText(header.totalCoins),
    fee_pool: amountText(header.feePool),
    fees_paid: amountText(fees),
    base_fee_in_stroops: header.baseFee,
    base_reserve_in_stroops: header.baseReserve,
    max_tx_set_size: header.maxTxSetSize,
  };
}

function withTransaction(transaction: AppliedTransaction): OperationRecord[] {
  const summary = transactionSummary(transaction);
  return operationRecords(transaction).map((operation) => ({
    ...operation,
    transaction: summary,
  }));
}

/** Reads the ledger that was asked for out of what its file holds. */
export function openLedger(
  closes: LedgerClose[],
  sequence: number,
): ArchivedLedger {
  const close = closes.find(
    ({ ledgerHeader }) => ledgerHeader.header.ledgerSeq === sequence,
  );
  if (close === undefined) {
    throw new UnreadableLedgerError(`the file of ${sequence} is another one`);
  }
  const transactions = appliedTransactions(close);
  return {
    record: ledgerRecord(close, transactions),
    operations: () => transactions.flatMap(withTransaction),
    find: (hash) => {
      const found = transactions.find(
        (own) => own.hash === hash || own.innerHash === hash,
      );
      return (
        found && {
          record: () => transactionRecord(found, hash),
          operations: () => withTransaction(found),
          effects: () => effectRecords(found),
          metaXdr: () => found.meta.toXdr("base64"),
        }
      );
    },
    hashAt: (place) => transactions[place]?.hash,
    lifeOf: (contractId) => lifeIn(transactions, contractId),
  };
}
