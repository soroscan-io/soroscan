import type {
  PostQuantumSignature,
  PostQuantumLists,
} from "@/lib/indexer/client";
import type { KnownName } from "@/lib/labels";
import { keptText, LONGEST_TEXT } from "@/lib/project-choices";
import {
  POST_QUANTUM_KINDS,
  type PostQuantumKind,
} from "@/lib/signature-kinds";

/** What somebody wants to see of the accounts, signatures and contracts. */
export interface Choices {
  text: string;
  /** in the order of the menu, each once; all of them when empty */
  kinds: PostQuantumKind[];
}

const PARAM = { text: "q", kind: "kind" };

/** Whatever is mistyped in an address counts as not chosen. */
export function readChoices(params: URLSearchParams): Choices {
  const kinds = params.getAll(PARAM.kind);
  return {
    text: (params.get(PARAM.text) ?? "").slice(0, LONGEST_TEXT),
    kinds: POST_QUANTUM_KINDS.filter((kind) => kinds.includes(kind)),
  };
}

/** The same address with other choices, of which the usual ones are left out. */
export function writeChoices(
  params: URLSearchParams,
  { text, kinds }: Choices,
): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(PARAM.text);
  next.delete(PARAM.kind);
  const kept = keptText(text).trim();
  if (kept !== "") {
    next.set(PARAM.text, kept);
  }
  for (const kind of kinds) {
    next.append(PARAM.kind, kind);
  }
  return next;
}

/** The newest signature of every account that made one, the newest first. */
export function latestOfEach(
  signatures: PostQuantumSignature[],
): PostQuantumSignature[] {
  const seen = new Set<string>();
  return signatures.filter(({ account }) => {
    const isFirst = !seen.has(account);
    seen.add(account);
    return isFirst;
  });
}

/** Those that have every word somewhere, and any of the chosen kinds. */
export function matching(
  { accounts, signatures, contracts }: PostQuantumLists,
  { text, kinds }: Choices,
  names: ReadonlyMap<string, KnownName>,
): PostQuantumLists {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (address: string, ...others: (string | undefined)[]) => {
    const all = [address, names.get(address)?.name, ...others]
      .join(" ")
      .toLowerCase();
    return words.every((word) => all.includes(word));
  };
  const isChosen = (kind: PostQuantumKind) =>
    kinds.length === 0 || kinds.includes(kind);
  return {
    accounts: accounts.filter(
      (one) => one.kinds.some(isChosen) && has(one.account),
    ),
    signatures: signatures.filter(
      ({ kind, account, txHash, contract, functionName }) =>
        isChosen(kind) && has(account, txHash, contract, functionName),
    ),
    contracts: contracts.filter(
      (one) => one.kinds.some(isChosen) && has(one.contract, one.program),
    ),
  };
}
