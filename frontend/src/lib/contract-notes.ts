import { sanitizeChainText } from "@/lib/format";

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
const WASM_HEADER = 8;
const CUSTOM = 0;
const WORD = 4;

/**
 * What the custom sections with one name hold, all of it in a row: a tool
 * that adds something to a finished wasm file writes a section of its own.
 */
function sectionsOf(wasm: Uint8Array, wanted: string): Uint8Array {
  const found: Uint8Array[] = [];
  let at = WASM_HEADER;
  // wasm writes a length seven bits at a time, the lowest ones first
  const readLength = () => {
    let length = 0;
    for (let shift = 0; shift < 32; shift += 7) {
      const byte = wasm[at++];
      length += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) {
        return length;
      }
    }
    throw new Error("a length that does not end");
  };
  while (at < wasm.length) {
    const kind = wasm[at++];
    const length = readLength();
    const end = at + length;
    if (kind === CUSTOM) {
      const nameLength = readLength();
      const body = at + nameLength;
      if (new TextDecoder().decode(wasm.subarray(at, body)) === wanted) {
        found.push(wasm.subarray(body, end));
      }
    }
    at = end;
  }
  return Uint8Array.from(found.flatMap((part) => [...part]));
}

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
    pairs = pairsOf(sectionsOf(wasm, SECTION));
  } catch {
    return {};
  }
  return {
    title: pairs.get("title"),
    description: pairs.get("desc"),
    version: pairs.get("binver"),
    sdk: pairs.get("rssdkver")?.split("#")[0],
    repository: /^github:([\w.-]+\/[\w.-]+)$/.exec(
      pairs.get("source_repo") ?? "",
    )?.[1],
  };
}
