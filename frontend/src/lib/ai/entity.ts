import type { AiEntityKind, AiRef } from "@/lib/ai/client";
import { classifySearch } from "@/lib/search";

const KIND_BY_SEGMENT: Record<string, AiEntityKind> = {
  tx: "tx",
  account: "account",
  contract: "contract",
  ledger: "ledger",
  asset: "asset",
};

const KIND_LABELS: Record<AiEntityKind, string> = {
  tx: "Transaction",
  account: "Account",
  contract: "Contract",
  ledger: "Ledger",
  asset: "Asset",
};

// an asset page is addressed as "CODE-ISSUER" (or "XLM" for the native asset),
// which is not a single strkey, so it bypasses the classifier
const ASSET_ID = /^([A-Za-z0-9]{1,12}-G[A-Z2-7]{55}|XLM)$/;

export function kindLabel(kind: AiEntityKind): string {
  return KIND_LABELS[kind];
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null; // visitors can type a broken escape such as %zz
  }
}

/**
 * Reads the entity the visitor is currently looking at from the route path, to
 * pass as an optional context hint. The classified id wins over the url
 * segment, so a malformed path yields no hint rather than a bad reference.
 */
export function routeEntityFromPath(pathname: string): AiRef | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length < 2) {
    return null;
  }
  const kind = KIND_BY_SEGMENT[parts[0]];
  if (!kind) {
    return null;
  }
  const raw = decodeSegment(parts[1]);
  if (raw === null) {
    return null;
  }
  if (kind === "asset") {
    return ASSET_ID.test(raw) ? { kind, id: raw } : null;
  }
  const target = classifySearch(raw);
  if (target.type !== kind) {
    return null;
  }
  return { kind, id: target.value };
}

export function suggestionsFor(kind: AiEntityKind): string[] {
  switch (kind) {
    case "tx":
      return [
        "What happened in this transaction?",
        "Were any contracts called?",
      ];
    case "contract":
      return ["What does this contract do?", "Which functions are used most?"];
    case "account":
      return ["What has this account been doing?", "What does it hold?"];
    case "ledger":
      return ["What is notable in this ledger?", "How busy was this ledger?"];
    case "asset":
      return ["What is this token?", "How many holders does it have?"];
  }
}

export const GENERAL_SUGGESTIONS = [
  "What is Soroban?",
  "How do trustlines work on Stellar?",
];
