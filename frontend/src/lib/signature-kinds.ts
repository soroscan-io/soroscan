export type PostQuantumKind = "ml_dsa_44" | "ml_dsa_65" | "ml_dsa_87";

/** What a signature is made with, as the index names it. */
export type SignatureKind =
  | "ed25519"
  | "secp256k1"
  | "secp256r1"
  | PostQuantumKind
  | "hash_x"
  | "unknown";

export const KIND_NAMES: Record<SignatureKind, string> = {
  ed25519: "Ed25519",
  secp256k1: "secp256k1",
  secp256r1: "secp256r1",
  ml_dsa_44: "ML-DSA-44",
  ml_dsa_65: "ML-DSA-65",
  ml_dsa_87: "ML-DSA-87",
  hash_x: "Secret of a hash",
  unknown: "Unknown kind",
};

export const POST_QUANTUM_KINDS: PostQuantumKind[] = [
  "ml_dsa_44",
  "ml_dsa_65",
  "ml_dsa_87",
];

export function isSignatureKind(value: unknown): value is SignatureKind {
  return typeof value === "string" && Object.hasOwn(KIND_NAMES, value);
}

export function isPostQuantumKind(value: unknown): value is PostQuantumKind {
  return POST_QUANTUM_KINDS.some((kind) => kind === value);
}
