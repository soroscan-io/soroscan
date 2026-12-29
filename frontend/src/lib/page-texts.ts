import { sanitizeChainText, truncateMiddle } from "@/lib/format";
import type { AssetRef } from "@/lib/horizon/client";
import {
  kindOf,
  warningOf,
  type KnownName,
  type Mark,
  type Project,
} from "@/lib/labels";
import type { NetworkId } from "@/lib/network";
import { contractsOf } from "@/lib/projects";
import type { Place } from "@/lib/search";

/** What a page is called outside of it: in a tab, a search, a shared link. */
export interface PageText {
  title: string;
  /** missing where the one of the whole site says it best */
  description?: string;
}

const LONGEST = { name: 60, kind: 30, about: 120, note: 200 };

/** Cleaned and cut like `UntrustedText`, for places without any markup. */
function plain(text: string, longest: number): string {
  const clean = sanitizeChainText(text).replace(/\s+/g, " ").trim();
  return clean.length > longest ? `${clean.slice(0, longest)}...` : clean;
}

const titled = (title: string) => `${title} - Soroscan`;

const short = (id: string) => truncateMiddle(id, 6);

function nameOf({ name }: KnownName): string {
  // the title says it already
  return plain(name, LONGEST.name).replace(/ \(do not use\)$/i, "");
}

/** What to know about an address, or a token of one, before all else. */
function reasonOf(
  mark: Mark,
  thing: "account" | "contract" | "token",
): string | undefined {
  const { report } = mark;
  if (report !== undefined) {
    const subject =
      thing === "token" ? "The issuer of this token" : "This address";
    return `${subject} was reported: ${plain(report.note, LONGEST.note)}`;
  }
  return warningOf(mark) === undefined
    ? undefined
    : `Do not use this ${thing}. Its own project warns about it.`;
}

/** Whose an address is, and what it is there for. */
function whoItIs(
  address: string,
  known: KnownName,
  project: Project | undefined,
): string {
  const kind = plain(kindOf(address, known) ?? "", LONGEST.kind).toLowerCase();
  const kindWithArticle = `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}`;
  const thing = address.startsWith("C") ? "contract" : "account";
  const owner =
    project === undefined || project.name === known.name
      ? ""
      : ` of ${plain(project.name, LONGEST.name)}`;
  const replaced = known.tags?.includes("old")
    ? ", replaced by a newer one"
    : "";
  return `${nameOf(known)} is ${kindWithArticle} ${thing}${owner} on Stellar${replaced}.`;
}

function addressText(
  thing: "account" | "contract",
  address: string,
  mark: Mark,
  project: Project | undefined,
  /** for one that nobody has a name for, and what any other has to show */
  otherwise: { unknown: string; shows: string },
): PageText {
  const { known } = mark;
  const warning = warningOf(mark);
  const unnamed = thing === "account" ? "Account" : "Contract";
  const what = known ? `${nameOf(known)} ${thing}` : warning ? thing : unnamed;
  const title = `${what} ${short(address)}`;
  return {
    title: titled(warning === undefined ? title : `${warning}: ${title}`),
    description:
      reasonOf(mark, thing) ??
      (known === undefined
        ? otherwise.unknown
        : `${whoItIs(address, known, project)} ${otherwise.shows}`),
  };
}

export function accountText(
  address: string,
  mark: Mark,
  project?: Project,
): PageText {
  return addressText("account", address, mark, project, {
    unknown:
      "A Stellar account on Soroscan: balances, transactions, and Soroban activity.",
    shows: "See its balances, transactions, and Soroban activity on Soroscan.",
  });
}

export function contractText(
  address: string,
  mark: Mark,
  project?: Project,
): PageText {
  return addressText("contract", address, mark, project, {
    unknown:
      "A contract on Stellar: whether its code can change, who is behind it, what it holds, and how much it is used, on Soroscan.",
    shows:
      "See whether its code can change, what it holds, and how much it is used, on Soroscan.",
  });
}

/** Anybody can take the name of a token, so its issuer is always named too. */
export function tokenText(
  { code, issuer }: AssetRef,
  mark: Mark = {},
): PageText {
  if (issuer === undefined) {
    return {
      title: titled(code),
      description: `${code}, the coin of the Stellar network: its price, its supply, and what it is for, on Soroscan.`,
    };
  }
  const { known } = mark;
  const warning = warningOf(mark);
  const title = `${code} by ${known ? nameOf(known) : short(issuer)}`;
  return {
    title: titled(warning === undefined ? title : `${warning}: ${title}`),
    description:
      reasonOf(mark, "token") ??
      `${code} on Stellar, issued by ${known ? nameOf(known) : truncateMiddle(issuer)}: price, holders, and supply, on Soroscan.`,
  };
}

export function tokensNamedText(code: string): PageText {
  return {
    title: titled(`Tokens named ${code}`),
    description: `Every token on Stellar that is named ${code}, who issued it, and how many accounts hold it.`,
  };
}

/** There can be more of them than the list names. */
function whatIsKnown(project: Project): string {
  const some = (number: number, what: string) =>
    number > 0 ? [`${number} of its ${what}`] : [];
  const known = [
    ...some(contractsOf(project).length, "contracts"),
    ...some(project.tokens.length, "tokens"),
  ];
  return known.join(" and ") || `${project.addresses.length} of its accounts`;
}

function howItStands(project: Project): string {
  if (project.isGone) {
    return "It is no longer online.";
  }
  return project.addresses.length === 0
    ? "Its contracts and accounts on Stellar are not known yet."
    : `Soroscan knows ${whatIsKnown(project)} on Stellar.`;
}

export function projectText(project?: Project): PageText {
  return project === undefined
    ? { title: titled("Project") }
    : {
        title: titled(`${plain(project.name, LONGEST.name)} on Stellar`),
        description: `${plain(project.about, LONGEST.about)} ${howItStands(project)}`,
      };
}

export function transactionText(hash: string): PageText {
  return {
    title: titled(`Transaction ${short(hash)}`),
    description:
      "A Stellar transaction on Soroscan: operations, Soroban contract events, and fees, decoded.",
  };
}

export function ledgerText(sequence: number): PageText {
  return {
    title: titled(`Ledger ${sequence}`),
    description:
      sequence === 0
        ? undefined
        : `Stellar ledger ${sequence} on Soroscan: transactions, operations, and close time.`,
  };
}

export const HOME_TEXTS: Record<NetworkId, PageText> = {
  mainnet: {
    title: titled("Stellar block explorer with Soroban contracts"),
    description:
      "Look up any transaction, account, token, smart contract or ledger on Stellar and Soroban, and see what is happening on the network now. Free and open source.",
  },
  testnet: {
    title: titled("Stellar testnet explorer"),
    description:
      "Look up any transaction, account, token, smart contract or ledger on Stellar testnet, the network for trying things out. Free and open source.",
  },
  futurenet: {
    title: titled("Stellar futurenet explorer"),
    description:
      "Look up any transaction, account, token, smart contract or ledger on Stellar futurenet, where new features run first. Free and open source.",
  },
};

export const CONTRACTS_TEXT: PageText = {
  title: titled("Most used contracts on Stellar"),
  description:
    "Which smart contracts on Stellar are called the most, which are rising and which are new, over 24 hours, 7 days, 30 days and a year.",
};

export const POST_QUANTUM_TEXT: PageText = {
  title: titled("Post-quantum signatures on Stellar"),
  description:
    "Which smart accounts on Stellar signed with ML-DSA, the post-quantum signature designed to resist quantum computers, and which contracts can check it.",
};

/** What the address of a page names when it is as it should be. */
export const EXPECTED: Record<Place, string> = {
  account: "account address",
  contract: "contract address",
  tx: "transaction hash",
  ledger: "ledger number",
  asset: "token",
};

export function invalidText(expected: Place): PageText {
  return { title: titled(`Not a valid ${EXPECTED[expected]}`) };
}

export function secretText(secret: string): PageText {
  return { title: titled(`That was a ${secret}`) };
}

export const NOT_FOUND_TEXT: PageText = { title: titled("Page not found") };
