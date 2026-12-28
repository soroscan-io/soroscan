import { hash, StrKey } from "@stellar/stellar-sdk/base";
import { hexOf } from "@/lib/hex";
import type { SignatureKind } from "@/lib/signature-kinds";

export interface DecoratedSignature {
  hint: string; // hex of the last 4 bytes of the signer's public key
  signature: string; // base64, exactly as Horizon reports it
  kind: SignatureKind;
}

function bytesOf(base64: string): Uint8Array | undefined {
  try {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function u32At(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at] << 24) |
      (bytes[at + 1] << 16) |
      (bytes[at + 2] << 8) |
      bytes[at + 3]) >>>
    0
  );
}

function padded(length: number): number {
  return length + ((4 - (length % 4)) % 4);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) {
      return false;
    }
  }
  return true;
}

/** An envelope takes only two kinds, and the hint of one is the end of a hash. */
function kindOf(hint: Uint8Array, signature: Uint8Array): SignatureKind {
  return sameBytes(hash(signature).subarray(28), hint) ? "hash_x" : "ed25519";
}

/** Reads a list of signatures that ends at a place, and where it begins. */
function signaturesBefore(
  envelope: Uint8Array,
  end: number,
  signatures: string[],
): { start: number; found: DecoratedSignature[] } | undefined {
  const expected: Uint8Array[] = [];
  for (const signature of signatures) {
    const bytes = bytesOf(signature);
    if (bytes === undefined) {
      return undefined;
    }
    expected.push(bytes);
  }
  const start =
    end -
    4 -
    expected.reduce((sum, bytes) => sum + 8 + padded(bytes.length), 0);
  if (start < 0 || u32At(envelope, start) !== signatures.length) {
    return undefined;
  }
  let at = start + 4;
  const found: DecoratedSignature[] = [];
  for (let index = 0; index < expected.length; index++) {
    const hint = envelope.subarray(at, at + 4);
    at += 4;
    if (u32At(envelope, at) !== expected[index].length) {
      return undefined;
    }
    at += 4;
    const body = envelope.subarray(at, at + expected[index].length);
    at += padded(expected[index].length);
    if (!sameBytes(body, expected[index])) {
      return undefined;
    }
    found.push({
      hint: hexOf(hint),
      signature: signatures[index],
      kind: kindOf(hint, body),
    });
  }
  return { start, found };
}

const EXTENSION_BYTES = 4; // between the two lists of a fee bump, always zero

/**
 * Recovers the signer hints for a transaction's signatures. The
 * decorated signature vector is the last field of every envelope shape,
 * and its exact size follows from the signature lengths Horizon
 * reports, so the tail parses without decoding the transaction itself.
 * Every parsed signature must byte-match Horizon's copy; any mismatch
 * discards the whole parse instead of risking a wrong attribution.
 *
 * @param inner - the signatures of the transaction a fee bump wraps, which
 * stand right before its own and follow them in the answer
 */
export function extractSignatureHints(
  envelopeXdr: string,
  signatures: string[],
  inner: string[] = [],
): DecoratedSignature[] | undefined {
  const envelope = bytesOf(envelopeXdr);
  if (envelope === undefined || signatures.length === 0) {
    return undefined;
  }
  const outer = signaturesBefore(envelope, envelope.length, signatures);
  if (outer === undefined || inner.length === 0) {
    return outer?.found;
  }
  const wrapped = signaturesBefore(
    envelope,
    outer.start - EXTENSION_BYTES,
    inner,
  );
  return wrapped && [...outer.found, ...wrapped.found];
}

/** The 4-byte hint (hex) of a G address, for matching signatures to signers. */
export function addressHint(address: string): string | undefined {
  try {
    return hexOf(StrKey.decodeEd25519PublicKey(address).subarray(28));
  } catch {
    return undefined;
  }
}
