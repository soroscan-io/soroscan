import { sanitizeChainText } from "@/lib/format";
import { customSection } from "@/lib/wasm";

/** What the author of a contract wrote into its code about it. */
export interface ContractNotes {
  title?: string;
  description?: string;
  version?: string;
  sdk?: string;
  /** where the source is on GitHub, as "owner/name" */
  repository?: string;
}

const SECTION = "contractmetav0";
const WORD = 4;

// the owner has no dot in it, which tells it from the name of a website
const REPOSITORY = /^(?:github:)?([A-Za-z0-9-]+\/[\w.-]+)$/;

/** The section is a run of pairs, each of them a kind, a name and a value. */
function pairsOf(section: Uint8Array): Map<string, string> {
  const view = new DataView(
    section.buffer,
    section.byteOffset,
    section.byteLength,
  );
  let at = 0;
  const readText = () => {
    const start = at + WORD;
    const end = start + view.getUint32(at);
    at = start + Math.ceil((end - start) / WORD) * WORD;
    return sanitizeChainText(
      new TextDecoder().decode(section.subarray(start, end)),
    ).trim();
  };
  const pairs = new Map<string, string>();
  while (at < section.length) {
    at += WORD; // there is only one kind so far
    const name = readText();
    const value = readText();
    if (value !== "") {
      pairs.set(name, value);
    }
  }
  return pairs;
}

/** Anyone can write anything in there, so none of it proves a thing. */
export function contractNotes(wasm: Uint8Array): ContractNotes {
  let pairs: Map<string, string>;
  try {
    pairs = pairsOf(customSection(wasm, SECTION));
  } catch {
    return {};
  }
  return {
    title: pairs.get("title"),
    description: pairs.get("desc") ?? pairs.get("Description"),
    version: pairs.get("binver"),
    sdk: pairs.get("rssdkver")?.split("#")[0],
    repository: REPOSITORY.exec(pairs.get("source_repo") ?? "")?.[1],
  };
}
