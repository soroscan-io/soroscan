import {
  TransactionEnvelope,
  TransactionResult,
  type LedgerKey,
} from "@stellar/stellar-sdk/xdr";
import { presentOperation } from "@/lib/activity";
import {
  innerTransaction,
  operationsOf,
  type EndedTransaction,
} from "@/lib/archive/applied";
import { operationEffects } from "@/lib/archive/effects";
import { operationRecords } from "@/lib/archive/operations";
import { accountText } from "@/lib/archive/values";
import { movementsFor, type Movement } from "@/lib/balance-changes";
import type { HistoryEntry } from "@/lib/history";
import type { EffectRecord, TxRecord } from "@/lib/horizon/client";

/** The part of a row that says what a transaction did for an account. */
type Told = Pick<HistoryEntry, "operations" | "moved" | "isUntold">;

function holderOf(key: LedgerKey): string | undefined {
  switch (key.type) {
    case "account":
      return accountText(key.account.accountId);
    case "trustline":
      return accountText(key.trustLine.accountId);
    default:
      return undefined;
  }
}

/** What a contract call may write, which it has to say before it runs. */
function writableKeys({ envelope }: EndedTransaction): LedgerKey[] {
  const { ext } = innerTransaction(envelope);
  return ext.type === "sorobanData"
    ? ext.sorobanData.resources.footprint.readWrite
    : [];
}

function movedFor(
  transaction: EndedTransaction,
  account: string,
): Movement[] | undefined {
  const holders = writableKeys(transaction).map(holderOf);
  const effects: EffectRecord[] = [];
  for (const operation of operationsOf(transaction)) {
    const told = operationEffects(operation);
    if (told !== undefined) {
      effects.push(...told);
    } else if ([operation.source, ...holders].includes(account)) {
      return undefined;
    }
  }
  return movementsFor(effects, account);
}

function read(record: TxRecord, account: string): Told {
  const transaction: EndedTransaction = {
    id: BigInt(record.paging_token),
    hash: record.hash,
    closedAt: record.created_at,
    envelope: TransactionEnvelope.fromXdr(record.envelope_xdr ?? "", "base64"),
    result: TransactionResult.fromXdr(record.result_xdr ?? "", "base64"),
  };
  const operations = operationRecords(transaction);
  const own = operations.filter((operation) => {
    const { from, to } = presentOperation(operation);
    return [from, to].includes(account);
  });
  const moved = movedFor(transaction, account);
  return {
    operations: own.length > 0 ? own : operations,
    moved,
    isUntold: moved === undefined,
  };
}

/** Reads what a transaction did from what was signed and from how it ended. */
export function readListed(record: TxRecord, account: string): Told {
  try {
    return read(record, account);
  } catch {
    // a newer version of the network can write what is not known here yet
    return {
      operations: [
        {
          id: record.paging_token,
          paging_token: record.paging_token,
          transaction_hash: record.hash,
          transaction_successful: record.successful,
          created_at: record.created_at,
          type: "transaction",
          source_account: record.source_account,
        },
      ],
      isUntold: true,
    };
  }
}
