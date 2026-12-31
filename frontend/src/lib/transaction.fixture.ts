// Writes transactions the way a list of them has them: what was signed, and
// how it ended.
import {
  Account,
  Asset,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk/base";
import * as xdr from "@stellar/stellar-sdk/xdr";
import { bytesOf, contractAddress } from "./ledger-entry.fixture";

/** An operation, and how it ended. */
export interface Step {
  operation: xdr.Operation;
  result: xdr.OperationResultTr;
  /** the accounts whose XLM it says it may change */
  holders?: string[];
}

/** Sends some XLM. */
export const paying = (from: string, to: string, amount: string): Step => ({
  operation: Operation.payment({
    source: from,
    destination: to,
    asset: Asset.native(),
    amount,
  }),
  result: xdr.OperationResultTr.payment(xdr.PaymentResult.paymentSuccess()),
});

/** Calls a contract, which may change the balances of these accounts. */
export const calling = (
  caller: string,
  contract: string,
  name: string,
  holders: string[] = [],
): Step => ({
  operation: Operation.invokeHostFunction({
    source: caller,
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: contractAddress(contract),
        functionName: bytesOf(name),
        args: [],
      }),
    ),
    auth: [],
  }),
  result: xdr.OperationResultTr.invokeHostFunction(
    xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(new Uint8Array(32)),
  ),
  holders,
});

const accountKey = (address: string) =>
  xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: xdr.PublicKey.publicKeyTypeEd25519(
        StrKey.decodeEd25519PublicKey(address),
      ),
    }),
  );

function envelopeOf(steps: Step[], sender: string, payer?: string) {
  const builder = new TransactionBuilder(new Account(sender, "1"), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC,
  });
  for (const { operation, holders } of steps) {
    builder.addOperation(operation);
    if (holders !== undefined) {
      builder.setSorobanData(
        new SorobanDataBuilder().setReadWrite(holders.map(accountKey)).build(),
      );
    }
  }
  const own = builder.setTimeout(0).build();
  return payer === undefined
    ? own.toEnvelope()
    : TransactionBuilder.buildFeeBumpTransaction(
        payer,
        "200",
        own,
        Networks.PUBLIC,
      ).toEnvelope();
}

function endOf(steps: Step[], hasFailed: boolean, payer?: string) {
  const results = steps.map(({ result }) =>
    xdr.OperationResult.opInner(result),
  );
  const feeCharged = 100n;
  if (payer === undefined) {
    return new xdr.TransactionResult({
      feeCharged,
      result: hasFailed
        ? xdr.TransactionResultResult.txFailed(results)
        : xdr.TransactionResultResult.txSuccess(results),
      ext: xdr.TransactionResultExt.v0(),
    });
  }
  const pair = new xdr.InnerTransactionResultPair({
    transactionHash: new Uint8Array(32),
    result: new xdr.InnerTransactionResult({
      feeCharged,
      result: hasFailed
        ? xdr.InnerTransactionResultResult.txFailed(results)
        : xdr.InnerTransactionResultResult.txSuccess(results),
      ext: xdr.InnerTransactionResultExt.v0(),
    }),
  });
  return new xdr.TransactionResult({
    feeCharged,
    result: hasFailed
      ? xdr.TransactionResultResult.txFeeBumpInnerFailed(pair)
      : xdr.TransactionResultResult.txFeeBumpInnerSuccess(pair),
    ext: xdr.TransactionResultExt.v0(),
  });
}

/** What a list says of a transaction with these steps, in its two parts. */
export function encoded(
  steps: Step[],
  {
    sender,
    payer,
    hasFailed = false,
  }: {
    sender: string;
    /** who pays the fee, where that is not the sender */
    payer?: string;
    hasFailed?: boolean;
  },
) {
  return {
    envelope_xdr: envelopeOf(steps, sender, payer).toXdr("base64"),
    result_xdr: endOf(steps, hasFailed, payer).toXdr("base64"),
  };
}
