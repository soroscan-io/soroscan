import type { SignatureKind } from "@/lib/signature-kinds";
import { importsOf } from "@/lib/wasm";

// what the network calls the functions that check each kind
const CHECKS: [name: string, kind: SignatureKind][] = [
  ["c.0", "ed25519"],
  ["c.2", "secp256k1"],
  ["c.3", "secp256r1"],
  ["c.A", "ml_dsa_44"],
  ["c.B", "ml_dsa_65"],
  ["c.C", "ml_dsa_87"],
];

/** The kinds of signatures that a contract with this code can check by itself. */
export function signatureChecks(wasm: Uint8Array): SignatureKind[] {
  try {
    const imports = importsOf(wasm);
    return CHECKS.filter(([name]) => imports.includes(name)).map(
      ([, kind]) => kind,
    );
  } catch {
    return []; // nobody can tell, so the page says nothing of it
  }
}
