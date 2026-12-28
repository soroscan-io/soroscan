import { expect, test } from "vitest";
import {
  Asset,
  DecoratedSignature as XdrDecoratedSignature,
  FeeBumpTransaction,
  FeeBumpTransactionEnvelope,
  FeeBumpTransactionExt,
  FeeBumpTransactionInnerTx,
  Memo,
  MuxedAccount,
  Operation,
  OperationBody,
  PaymentOp,
  Preconditions,
  Transaction,
  TransactionEnvelope,
  TransactionExt,
  TransactionV1Envelope,
} from "@stellar/stellar-sdk/xdr";
import { hash, StrKey } from "@stellar/stellar-sdk/base";
import { addressHint, extractSignatureHints } from "./signatures";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function signedBy(decorated: XdrDecoratedSignature[]): TransactionV1Envelope {
  const tx = new Transaction({
    sourceAccount: MuxedAccount.keyTypeEd25519(new Uint8Array(32).fill(7)),
    fee: 100,
    seqNum: 1n,
    cond: Preconditions.precondNone(),
    memo: Memo.memoNone(),
    operations: [
      new Operation({
        sourceAccount: null,
        body: OperationBody.payment(
          new PaymentOp({
            destination: MuxedAccount.keyTypeEd25519(
              new Uint8Array(32).fill(9),
            ),
            asset: Asset.assetTypeNative(),
            amount: 10n,
          }),
        ),
      }),
    ],
    ext: TransactionExt.v0(),
  });
  return new TransactionV1Envelope({ tx, signatures: decorated });
}

function envelopeOf(decorated: XdrDecoratedSignature[]): string {
  return TransactionEnvelope.envelopeTypeTx(signedBy(decorated)).toXdr(
    "base64",
  );
}

/** The same transaction with its fee paid and signed for by another account. */
function feeBumpOf(
  decorated: XdrDecoratedSignature[],
  inner: XdrDecoratedSignature[],
): string {
  const tx = new FeeBumpTransaction({
    feeSource: MuxedAccount.keyTypeEd25519(new Uint8Array(32).fill(5)),
    fee: 400n,
    innerTx: FeeBumpTransactionInnerTx.envelopeTypeTx(signedBy(inner)),
    ext: FeeBumpTransactionExt.v0(),
  });
  return TransactionEnvelope.envelopeTypeTxFeeBump(
    new FeeBumpTransactionEnvelope({ tx, signatures: decorated }),
  ).toXdr("base64");
}

test("recovers hints from the envelope tail and verifies each signature", () => {
  const sigA = new Uint8Array(64).fill(1);
  const sigB = new Uint8Array(64).fill(2);
  const envelope = envelopeOf([
    new XdrDecoratedSignature({
      hint: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
      signature: sigA,
    }),
    new XdrDecoratedSignature({
      hint: new Uint8Array([0x01, 0x02, 0x03, 0x04]),
      signature: sigB,
    }),
  ]);
  const hints = extractSignatureHints(envelope, [
    toBase64(sigA),
    toBase64(sigB),
  ]);
  expect(hints).toEqual([
    { hint: "deadbeef", signature: toBase64(sigA), kind: "ed25519" },
    { hint: "01020304", signature: toBase64(sigB), kind: "ed25519" },
  ]);
});

test("tells the secret behind a hash from a signature", () => {
  const secret = new Uint8Array(32).fill(7);
  const given = (hint: Uint8Array) =>
    extractSignatureHints(
      envelopeOf([new XdrDecoratedSignature({ hint, signature: secret })]),
      [toBase64(secret)],
    )?.[0].kind;
  expect(given(hash(secret).slice(28))).toBe("hash_x");
  expect(given(new Uint8Array(4))).toBe("ed25519");
});

test("a paid fee leaves the signatures of the sender in the envelope", () => {
  const [fee, first, second] = [1, 2, 3].map((byte) => ({
    hint: String(byte).padStart(2, "0").repeat(4),
    decorated: new XdrDecoratedSignature({
      hint: new Uint8Array(4).fill(byte),
      signature: new Uint8Array(64).fill(byte),
    }),
    signature: toBase64(new Uint8Array(64).fill(byte)),
  }));
  const envelope = feeBumpOf(
    [fee.decorated],
    [first.decorated, second.decorated],
  );
  expect(
    extractSignatureHints(
      envelope,
      [fee.signature],
      [first.signature, second.signature],
    ),
  ).toEqual(
    [fee, first, second].map(({ hint, signature }) => ({
      hint,
      signature,
      kind: "ed25519",
    })),
  );
  // one that does not match takes the names of all of them away
  expect(
    extractSignatureHints(envelope, [fee.signature], [first.signature]),
  ).toBeUndefined();
});

test("a signature list that does not match the envelope is discarded", () => {
  const sig = new Uint8Array(64).fill(1);
  const envelope = envelopeOf([
    new XdrDecoratedSignature({
      hint: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
      signature: sig,
    }),
  ]);
  const other = toBase64(new Uint8Array(64).fill(3));
  expect(extractSignatureHints(envelope, [other])).toBeUndefined();
  expect(extractSignatureHints(envelope, [])).toBeUndefined();
  expect(extractSignatureHints("garbage!!!", [toBase64(sig)])).toBeUndefined();
  expect(extractSignatureHints("AAAA", [toBase64(sig)])).toBeUndefined();
});

test("address hints come from the last 4 key bytes", () => {
  const key = StrKey.decodeEd25519PublicKey(G1);
  const expected = Array.from(key.slice(28), (byte: number) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  expect(addressHint(G1)).toBe(expected);
  expect(
    addressHint("CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
  ).toBeUndefined();
  expect(addressHint("not an address")).toBeUndefined();
});
