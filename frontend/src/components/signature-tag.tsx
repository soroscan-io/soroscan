import { KeyRound } from "lucide-react";
import { OpTag } from "@/components/op-tag";
import {
  isPostQuantumKind,
  KIND_NAMES,
  type SignatureKind,
} from "@/lib/signature-kinds";

/** What a signature was made with. */
export function SignatureTag({ kind }: { kind: SignatureKind }) {
  const isPostQuantum = isPostQuantumKind(kind);
  return (
    <OpTag
      family={isPostQuantum ? "quantum" : "other"}
      icon={isPostQuantum ? undefined : KeyRound}
    >
      {KIND_NAMES[kind]}
    </OpTag>
  );
}
