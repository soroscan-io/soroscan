import { StrKey } from "@stellar/stellar-sdk/base";

/** Why a text leads nowhere, as far as that can be told. */
export type Problem =
  | { kind: "secret" | "phrase" | "shortened" | "typo" | "too-high" }
  | { kind: "pool" | "claimable" | "signer" | "ethereum" | "unknown" }
  | { kind: "name"; domain: string }
  | { kind: "characters"; of: "address" | "hash" }
  | { kind: "length"; of: "address" | "hash"; has: number; needs: number };

const ADDRESS_LENGTH = 56;
const MUXED_LENGTH = 69;
const HASH_LENGTH = 64;

const SECRET = /(?:^|[^A-Z0-9])S[A-Z2-7]{55}(?![A-Z0-9])/i;
// what can stand between the parts of a key: a line break, the dashes of
// groups, and characters nobody sees
const BETWEEN = /[\s\u200b-\u200f\u2060-]+/g;
// a token is written as its code and its issuer, and joined to one word those
// can look like a key as well
const PUBLIC_ID = /\b[GCM](?:[A-Z2-7]{55}|[A-Z2-7]{68})\b/gi;
const PHRASE_LENGTHS = [12, 15, 18, 21, 24];
// no phrase ever has one of these, and hardly any sentence goes without
const COMMON_WORDS =
  /\b(?:the|and|for|from|with|are|was|has|its|how|who|which|does|did|not)\b/i;
const SHORTENED = /^[A-Z0-9]{2,20}(?:\.{2,}|\u2026)[A-Z0-9]{2,20}$/i;
const FEDERATED = /^[^\s*]+\*([^\s*]+\.[^\s*]+)$/;
// written in capitals the beginning is enough to tell what is meant
const ADDRESS_LIKE = /^(?:[GCM][A-Z2-7]{12,}|[GCM][A-Z0-9]{39,})$/;
const SMALL_ADDRESS_LIKE = /^[gcm][a-z0-9]{39,}$/;
const HEX = /^(?:0x)?((?=[a-f]*\d)[0-9a-f]{13,})$/i;
const HASH_LIKE = /^(?:0x)?[A-Z0-9]{64}$/i;

/** Where a page address is sent on to that held something nobody may see. */
export const PAGE_WITHOUT_IT = {
  secret: "/secret-key",
  phrase: "/recovery-phrase",
};

/** Whether a text holds something that nobody may ever see. */
export function hasSecret(text: string): boolean {
  if (SECRET.test(text)) {
    return true;
  }
  // any long sentence without its blanks can look like a key, so there the
  // check decides that is part of every real one
  const joined = text
    .replace(PUBLIC_ID, "|")
    .replace(BETWEEN, "")
    .toUpperCase();
  return Array.from(joined.matchAll(/S(?=[A-Z2-7]{55})/g)).some(({ index }) =>
    StrKey.isValidEd25519SecretSeed(
      joined.slice(index, index + ADDRESS_LENGTH),
    ),
  );
}

function isPhrase(text: string): boolean {
  const words = text.split(/\s+/);
  return (
    PHRASE_LENGTHS.includes(words.length) &&
    words.every((word) => /^[a-z]{3,8}$/i.test(word)) &&
    !COMMON_WORDS.test(text)
  );
}

function readable(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a broken escape such as %zz
  }
}

/** Where a page address leads instead if any part of it is a secret. */
export function pageWithoutIt({
  pathname,
  search,
  hash,
}: Pick<Location, "pathname" | "search" | "hash">): string | undefined {
  const parts = [
    ...pathname.replaceAll("+", " ").split("/").map(readable),
    ...[search, hash.slice(1)].flatMap((text) =>
      [...new URLSearchParams(text)].flat(),
    ),
  ];
  if (parts.some(hasSecret)) {
    return PAGE_WITHOUT_IT.secret;
  }
  return parts.some(isPhrase) ? PAGE_WITHOUT_IT.phrase : undefined;
}

/** Whether a text holds the words that open a wallet, wherever they stand. */
export async function hasPhrase(text: string): Promise<boolean> {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const [shortest] = PHRASE_LENGTHS;
  if (words.length < shortest) {
    return false;
  }
  const list = await import("@/lib/phrase-words").catch(() => undefined);
  if (list === undefined) {
    return isPhrase(text);
  }
  let inARow = 0;
  return words.some((word) => {
    inARow = list.PHRASE_WORDS.has(word) ? inARow + 1 : 0;
    return inARow === shortest;
  });
}

/** The first thing that is wrong with a text that names nothing. */
export function problemOf(text: string): Problem {
  if (hasSecret(text)) {
    return { kind: "secret" };
  }
  if (isPhrase(text)) {
    return { kind: "phrase" };
  }
  const word = text.replace(/\s+/g, "");
  const key = word.toUpperCase();
  if (SHORTENED.test(word)) {
    return { kind: "shortened" };
  }
  const domain = FEDERATED.exec(text)?.[1];
  if (domain !== undefined) {
    return { kind: "name", domain };
  }
  if (
    StrKey.isValidLiquidityPool(key) ||
    /pools?\W+[0-9a-f]{64}\b/i.test(text)
  ) {
    return { kind: "pool" };
  }
  if (StrKey.isValidClaimableBalance(key) || /^0{8}[0-9a-f]{64}$/i.test(word)) {
    return { kind: "claimable" };
  }
  if (StrKey.isValidSignedPayload(key) || /^[TX][A-Z2-7]{55}$/.test(key)) {
    return { kind: "signer" };
  }
  if (/^0x[0-9a-f]{40}$/i.test(word)) {
    return { kind: "ethereum" };
  }
  if (/^\d{10,20}$/.test(word)) {
    return { kind: "too-high" };
  }
  const hex = HEX.exec(word)?.[1];
  if (hex !== undefined) {
    const has = hex.length;
    return { kind: "length", of: "hash", has, needs: HASH_LENGTH };
  }
  // a sentence in small letters can begin like an address, a word cannot
  if (ADDRESS_LIKE.test(word) || SMALL_ADDRESS_LIKE.test(text)) {
    if (/[0189]/.test(word)) {
      return { kind: "characters", of: "address" };
    }
    const has = word.length;
    const needs = key.startsWith("M") ? MUXED_LENGTH : ADDRESS_LENGTH;
    return has === needs
      ? { kind: "typo" }
      : { kind: "length", of: "address", has, needs };
  }
  return HASH_LIKE.test(word)
    ? { kind: "characters", of: "hash" }
    : { kind: "unknown" };
}

export interface Explained {
  title: string;
  text: string;
}

const PLAIN: Record<
  Exclude<Problem["kind"], "name" | "characters" | "length">,
  Explained
> = {
  secret: {
    title: "This is a secret key",
    text: "Whoever has it can take everything in the account, so never put it into a website or a chat. It was not looked up and not kept here. To find the account, use its address, which starts with G.",
  },
  phrase: {
    title: "This looks like a recovery phrase",
    text: "Whoever has it can take everything in the wallet, so never put it into a website or a chat. It was not looked up and not kept here. To find an account, use its address, which starts with G.",
  },
  shortened: {
    title: "The middle part is missing",
    text: "This was shortened to fit on a screen. Go back to where it came from and use the copy button there.",
  },
  typo: {
    title: "This address has a typo",
    text: "Every address carries a check against mistakes, and it fails here: at least one character is wrong. Copy it again from where it came from.",
  },
  "too-high": {
    title: "No ledger has such a high number",
    text: "Ledger numbers end at 4,294,967,295.",
  },
  pool: {
    title: "This is a liquidity pool",
    text: "A pool holds two tokens that anybody can trade against. Soroscan has no page for pools yet.",
  },
  claimable: {
    title: "This is a claimable balance",
    text: "It is a payment that waits until its receiver picks it up. Soroscan has no page for those yet, but the account that made it has one.",
  },
  signer: {
    title: "This is a signer, not an account",
    text: "It stands for something that may sign for an account. Look for the account instead, whose address starts with G.",
  },
  ethereum: {
    title: "This is an address of another blockchain",
    text: "It belongs to Ethereum or a network like it. An address on Stellar starts with G or C and has 56 characters.",
  },
  unknown: {
    title: "Nothing on Stellar looks like this",
    text: "Soroscan finds an address (56 characters, starts with G or C), a transaction (a hash of 64 characters), a ledger (its number) and a token (its name).",
  },
};

/** What to tell the reader about a problem, and what to do about it. */
export function explain(problem: Problem): Explained {
  switch (problem.kind) {
    case "name":
      return {
        title: `This is a name from ${problem.domain}`,
        text: "Soroscan cannot look up such names yet. The wallet or service that gave it out also knows the address behind it, which starts with G.",
      };
    case "characters":
      return problem.of === "address"
        ? {
            title: "This address has a typo",
            text: "An address on Stellar never holds 0, 1, 8 or 9. Often a 0 is the letter O, and a 1 the letter I.",
          }
        : {
            title: "This hash has a typo",
            text: "The hash of a transaction holds only the digits 0 to 9 and the letters A to F.",
          };
    case "length":
      return {
        title: `This ${problem.of} is too ${problem.has < problem.needs ? "short" : "long"}`,
        text: `It should have ${problem.needs} characters, and it has ${problem.has}. Copy it again from where it came from.`,
      };
    default:
      return PLAIN[problem.kind];
  }
}
