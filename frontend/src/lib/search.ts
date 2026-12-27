import { StrKey } from "@stellar/stellar-sdk/base";
import type { NetworkId } from "@/lib/network";
import {
  hasSecret,
  PAGE_WITHOUT_IT,
  problemOf,
  type Problem,
} from "@/lib/search-problem";

/** What has a page of its own. */
export type Place = "account" | "contract" | "tx" | "ledger" | "asset";

/** Where a search can lead: to one of those, or to a project. */
export interface Destination {
  type: Place | "project";
  /** as it stands in the address of the page */
  value: string;
  /** the network that a pasted link is about */
  network?: NetworkId;
}

export interface Found extends Destination {
  type: Place;
}

export type SearchTarget =
  Found | { type: "unknown"; value: string; problem: Problem };

/** The highest number a ledger can have, a u32. */
const LAST_LEDGER = 0xffffffff;

// spaces inside an address come from a line break or from a document, and the
// other characters are invisible
const BLANKS = /[\s\u200b-\u200f\u202a-\u202e\u2060]+/g;
// all that can stand around an address in a link or in a sentence
const EDGES = /[\s/\\?#&=,;()<>[\]{}|"'`]+/;
// what stays on a word at the end of a sentence, or in marked up text
const LOOSE = /^[.:!*_~-]+|[.:!*_~-]+$/g;
const TITLES =
  /\b(?:address|account|wallet|issuer|contract|from|to|destination|hash|tx|stellar(?::(?:pubnet|testnet))?)\s*[:=]\s*/gi;

const HASH = /^(?:0x)?([0-9a-f]{64})$/i;
const ASSET = /^([a-z0-9]{1,12})[-:]([a-z0-9]{56})(?:-[12])?$/i;
const CODE = /^\$?([a-z0-9]{1,12})$/i;
const NUMBER = /^#?(\d+)$/;
const GROUPED_NUMBER = /^#?(\d{1,3}(?:[ .,_']\d{3})+)$/;
const NAMED_NUMBER = /\b(?:ledgers?|blocks?)\b[\s/:#=]*(\d[\d.,_]*)/i;
const POOL_LINK = /pools?\W+[0-9a-f]{64}\b/i;

function ledgerOf(digits: string): Found | undefined {
  const sequence = Number(digits.replace(/\D/g, ""));
  return sequence <= LAST_LEDGER
    ? { type: "ledger", value: String(sequence) }
    : undefined;
}

/** What a single word names, if it names anything completely. */
function readWord(word: string): Found | undefined {
  // addresses are written in capitals, which not everything preserves
  const key = word.toUpperCase();
  if (
    StrKey.isValidEd25519PublicKey(key) ||
    StrKey.isValidMed25519PublicKey(key)
  ) {
    return { type: "account", value: key };
  }
  if (StrKey.isValidContract(key)) {
    return { type: "contract", value: key };
  }
  const hash = HASH.exec(word)?.[1];
  if (hash !== undefined) {
    return { type: "tx", value: hash.toLowerCase() };
  }
  const [, code, issuer] = ASSET.exec(word) ?? [];
  if (
    code !== undefined &&
    StrKey.isValidEd25519PublicKey(issuer.toUpperCase())
  ) {
    return { type: "asset", value: `${code}-${issuer.toUpperCase()}` };
  }
  return undefined;
}

/** The words of a text, without what stands around them in a link or a sentence. */
export function wordsOf(text: string): string[] {
  return text.split(EDGES).map((word) => word.replace(LOOSE, ""));
}

function networkOf(text: string): NetworkId | undefined {
  const named = /\b(testnet|futurenet)\b/i.exec(text)?.[1].toLowerCase();
  // a link that names no test network is about real money
  return (
    (named as NetworkId | undefined) ??
    (text.includes("://") ? "mainnet" : undefined)
  );
}

function read(text: string): Found | undefined {
  const bare = text.replace(TITLES, " ");
  const whole = readWord(bare.replace(BLANKS, ""));
  if (whole !== undefined) {
    return whole;
  }
  const digits = (NUMBER.exec(text) ?? GROUPED_NUMBER.exec(text))?.[1];
  if (digits !== undefined) {
    return ledgerOf(digits);
  }
  if (/^(?:xlm|native|lumens?)$/i.test(text)) {
    return { type: "asset", value: "XLM" };
  }
  if (POOL_LINK.test(text)) {
    return undefined;
  }
  for (const word of wordsOf(bare)) {
    const found = readWord(word);
    if (found !== undefined) {
      return found;
    }
  }
  const named = NAMED_NUMBER.exec(text)?.[1];
  return named === undefined ? undefined : ledgerOf(named);
}

/**
 * What a text leads to: an address, a hash, a number, the name of a token, or
 * a link from anywhere that holds one of them. A secret key leads nowhere,
 * whatever stands beside it.
 */
export function classifySearch(raw: string): SearchTarget {
  const text = raw.trim();
  if (hasSecret(text)) {
    return { type: "unknown", value: "", problem: { kind: "secret" } };
  }
  const found = read(text);
  if (found !== undefined) {
    const network = networkOf(text);
    return network === undefined ? found : { ...found, network };
  }
  const code = CODE.exec(text)?.[1];
  return code === undefined || NUMBER.test(text)
    ? { type: "unknown", value: text, problem: problemOf(text) }
    : { type: "asset", value: code };
}

/** What a text is that nobody may ever see, and nothing for any other. */
export function secretIn(text: string): Problem | undefined {
  const target = classifySearch(text);
  return target.type === "unknown" && target.problem.kind in PAGE_WITHOUT_IT
    ? target.problem
    : undefined;
}

/** What an identifier names when it is written exactly as it has to be. */
export function readId(id: string): Found | undefined {
  if (id === "XLM") {
    return { type: "asset", value: id };
  }
  // a hash can consist of digits alone
  const found = readWord(id) ?? (/^\d+$/.test(id) ? ledgerOf(id) : undefined);
  return found?.value === id ? found : undefined;
}

/** Whether it is one thing, and not the name that many tokens share. */
export function isExact({ type, value }: Destination): boolean {
  return type !== "asset" || value === "XLM" || value.includes("-");
}

export function searchTargetPath(target: Destination): string;
export function searchTargetPath(target: SearchTarget): string | null;
export function searchTargetPath(
  target: Destination | SearchTarget,
): string | null {
  return target.type === "unknown" ? null : `/${target.type}/${target.value}`;
}
