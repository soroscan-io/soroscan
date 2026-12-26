import { hash, StrKey } from "@stellar/stellar-sdk/base";
import { NETWORKS, type NetworkId } from "@/lib/network";

// how the network numbers what goes into the address of a contract
const CONTRACT_ID = 8;
const FROM_ASSET = 1;
const NATIVE = 0;
const SHORT_CODE = 1;
const LONG_CODE = 2;
const ED25519 = 0;

function number(value: number): number[] {
  return [0, 0, 0, value];
}

function assetBytes(code: string, issuer?: string): number[] {
  if (issuer === undefined) {
    return number(NATIVE);
  }
  const isShort = code.length <= 4;
  const padded = code.padEnd(isShort ? 4 : 12, "\0");
  return [
    ...number(isShort ? SHORT_CODE : LONG_CODE),
    ...new TextEncoder().encode(padded),
    ...number(ED25519),
    ...StrKey.decodeEd25519PublicKey(issuer),
  ];
}

/**
 * The address of the one contract that stands for an asset, XLM without an
 * issuer. It follows from the asset itself, so no other contract can have it.
 */
export function assetContract(
  network: NetworkId,
  code: string,
  issuer?: string,
): string {
  const { passphrase } = NETWORKS[network];
  const origin = [
    ...number(CONTRACT_ID),
    ...hash(passphrase),
    ...number(FROM_ASSET),
    ...assetBytes(code, issuer),
  ];
  return StrKey.encodeContract(hash(Uint8Array.from(origin)));
}
