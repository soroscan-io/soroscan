/**
 * How many signatures an envelope has at its end, and whether accounts signed
 * parts of the transaction beside those.
 */
export async function countSignatures(
  envelopeXdr: string,
): Promise<{ onEnvelope: number; hasMore: boolean }> {
  const { TransactionEnvelope } = await import("@stellar/stellar-sdk/xdr");
  const envelope = TransactionEnvelope.fromXdr(envelopeXdr, "base64");
  if (envelope.type === "envelopeTypeTxV0") {
    // from before there were contracts
    return { onEnvelope: envelope.v0.signatures.length, hasMore: false };
  }
  const outer = envelope.type === "envelopeTypeTx" ? undefined : envelope;
  const inner =
    envelope.type === "envelopeTypeTx"
      ? envelope.v1
      : envelope.feeBump.tx.innerTx.v1;
  return {
    onEnvelope:
      (outer?.feeBump.signatures.length ?? 0) + inner.signatures.length,
    hasMore: inner.tx.operations.some(
      ({ body }) =>
        body.type === "invokeHostFunction" &&
        body.invokeHostFunctionOp.auth.some(
          ({ credentials }) =>
            credentials.type !== "sorobanCredentialsSourceAccount",
        ),
    ),
  };
}
