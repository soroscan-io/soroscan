import { decompress } from "fzstd";
import { LedgerCloseMetaBatch } from "@stellar/stellar-sdk/xdr";
import {
  appliedTransactions,
  type AppliedTransaction,
  type LedgerClose,
} from "./applied";
import { batch } from "./ledgers.fixture";

/** The ledgers of the fixture, as they are after their file was read. */
export const closes: LedgerClose[] = LedgerCloseMetaBatch.fromXdr(
  decompress(batch),
).ledgerCloseMetas.map((meta) => {
  switch (meta.type) {
    case "v0":
      return meta.v0;
    case "v1":
      return meta.v1;
    case "v2":
      return meta.v2;
  }
});

export function closeOf(sequence: number): LedgerClose {
  const found = closes.find(
    ({ ledgerHeader }) => ledgerHeader.header.ledgerSeq === sequence,
  );
  if (found === undefined) {
    throw new Error(`no ledger ${sequence} in the fixture`);
  }
  return found;
}

export function onlyTransactionOf(sequence: number): AppliedTransaction {
  const [transaction, ...others] = appliedTransactions(closeOf(sequence));
  if (others.length > 0) {
    throw new Error(`more than one transaction in ${sequence}`);
  }
  return transaction;
}
