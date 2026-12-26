import type { NetworkId } from "@/lib/network";

const AI_ENTITY_KINDS = [
  "tx",
  "account",
  "contract",
  "ledger",
  "asset",
] as const;

export type AiEntityKind = (typeof AI_ENTITY_KINDS)[number];

export interface AiRef {
  kind: AiEntityKind;
  id: string;
}

export interface AiAsset {
  code: string;
  issuer?: string;
}

export interface AiView {
  kind: AiEntityKind;
  id: string;
  tab: string;
}

export interface AiAnalysis {
  summary: string;
  highlights: string[];
  caveats: string[];
  assets: AiAsset[];
  /** What was looked up for the answer; empty when nothing had to be. */
  about: AiRef[];
  view?: AiView;
}

/** What the reader has in front of them while asking. */
export interface AiPage {
  entity: AiRef | null;
  tab?: string;
  text: string;
}

export interface AiHistoryTurn {
  question: string;
  answer: string;
  about: AiRef[];
  page?: AiRef;
}

// the kind opens the path of a link, so an unknown one could lead off the site
function parseRef(value: unknown): AiRef | undefined {
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const kind = AI_ENTITY_KINDS.find((known) => known === o.kind);
    if (kind !== undefined && typeof o.id === "string") {
      return { kind, id: o.id };
    }
  }
  return undefined;
}

function parseView(value: unknown): AiView | undefined {
  const ref = parseRef(value);
  const tab = (value as Record<string, unknown> | undefined)?.tab;
  return ref && typeof tab === "string" ? { ...ref, tab } : undefined;
}

// Dev routes through the Vite proxy (see vite.config.ts) so the browser stays
// same-origin; production calls the cross-origin api host, which allow-lists
// the soroscan domains.
const AI_BASE = import.meta.env.DEV ? "/ai" : "https://api.soroscan.io/ai";

export class AiError extends Error {}

/**
 * Sends a free-form question to the analysis backend. The page and the earlier
 * turns only help it work out what the question is about; it reports what it
 * looked up in `about`.
 */
export async function askAi(
  question: string,
  network: NetworkId,
  page: AiPage | null,
  history: AiHistoryTurn[],
): Promise<AiAnalysis> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/v1/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        network,
        question,
        context: page?.entity ? { ...page.entity, tab: page.tab } : undefined,
        page_text: page?.text || undefined,
        history: history.length ? history : undefined,
      }),
    });
  } catch {
    throw new AiError("Could not reach the analysis service.");
  }
  if (!response.ok) {
    throw new AiError(
      response.status === 429
        ? "The analysis service is busy right now. Try again in a moment."
        : "The analysis service could not answer that.",
    );
  }
  const body = (await response.json()) as Partial<AiAnalysis> & {
    entities?: unknown;
  };
  if (typeof body.summary !== "string") {
    throw new AiError("The analysis service returned an unexpected response.");
  }
  return {
    summary: body.summary,
    highlights: Array.isArray(body.highlights) ? body.highlights : [],
    caveats: Array.isArray(body.caveats) ? body.caveats : [],
    assets: Array.isArray(body.assets)
      ? body.assets.filter(
          (asset): asset is AiAsset =>
            typeof asset?.code === "string" && asset.code !== "",
        )
      : [],
    about: Array.isArray(body.entities)
      ? body.entities.flatMap((entity) => parseRef(entity) ?? [])
      : [],
    view: parseView(body.view),
  };
}
