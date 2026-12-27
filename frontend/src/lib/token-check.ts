import { isLocked, issuerPowers } from "@/lib/account";
import { count } from "@/lib/flow/text";
import type {
  AccountRecord,
  AssetRef,
  AssetStatRecord,
} from "@/lib/horizon/client";
import { markOf, warningOf, type Labels, type Mark } from "@/lib/labels";
import { DAY, XLM } from "@/lib/market";
import { holdersOf } from "@/lib/same-code";

export type Level = "bad" | "warn" | "unknown" | "note" | "ok";

/** One plain statement about a token, and how much it should worry. */
export interface Finding {
  id: string;
  level: Level;
  title: string;
  text: string;
  /** the token the statement compares this one with */
  other?: AssetRef;
  /** the account or contract the statement ends with */
  who?: string;
}

/**
 * What the network and the public list say about a token. A fact is undefined
 * when it could not be read, which is never the same as a good answer.
 */
export interface TokenFacts {
  code: string;
  holders: number;
  flags: Partial<AccountRecord["flags"]>;
  /** the issuer on the public list of names and reports */
  mark?: Mark;
  /** null when the account no longer exists */
  issuer?: AccountRecord | null;
  /** when the issuer account was opened */
  openedAt?: string;
  /** the website that lists the token as its own; null when none does */
  website?: string | null;
  /** that website or the one the issuer names, when it was reported */
  reportedWebsite?: string;
  /** the token with this code that most accounts hold, when it is another */
  rival?: { issuer: string; holders: number; name?: string } | null;
  /** how many other tokens have the same code */
  namesakes?: number;
  /** the well known token whose code differs in nothing but capital letters */
  original?: AssetRef;
  /**
   * who can make more besides the issuer: the network's own contract for a
   * token lets its admin do so. null when that is the issuer itself
   */
  admin?: { address: string; isKnown: boolean } | null;
  /** USDC left of 100 that bought the token and sold it at once; null when that is impossible */
  roundTrip?: bigint | null;
  /** whether the issuer sells it and takes it back, like the share of a fund */
  isBoughtFromIssuer?: boolean;
  now: number;
}

const USDC = 10_000_000n;
const SPENT = 100n * USDC;
const EASY = 97n * USDC;
const HARD = 80n * USDC;

const YOUNG_DAYS = 90;
const OLD_DAYS = 365;
const MANY_HOLDERS = 10_000;

const RANK: Record<Level, number> = {
  bad: 0,
  warn: 1,
  unknown: 2,
  note: 3,
  ok: 4,
};

/**
 * The token most people mean by a code, when that is another one than this.
 * One with a warning about its issuer never is, whoever holds it.
 */
export function rivalOf(
  { issuer }: AssetRef,
  sameCode: AssetStatRecord[],
  labels: Labels,
): NonNullable<TokenFacts["rival"]> | null {
  const best = sameCode.find(
    ({ asset_issuer: other }) =>
      other === issuer || warningOf(markOf(labels, other)) === undefined,
  );
  return best === undefined || best.asset_issuer === issuer
    ? null
    : {
        issuer: best.asset_issuer,
        holders: holdersOf(best),
        name: labels.names.get(best.asset_issuer)?.name,
      };
}

function daysOpen({ openedAt, now }: TokenFacts): number | undefined {
  return openedAt === undefined
    ? undefined
    : Math.floor((now - Date.parse(openedAt)) / DAY);
}

/** Whether nobody can sign for the issuer anymore. */
function isIssuerLocked({ issuer: account }: TokenFacts): boolean {
  return account != null && isLocked(account);
}

/** Powers of an issuer are normal for a large, old and confirmed token. */
function isEstablished(facts: TokenFacts): boolean {
  const { mark, website, reportedWebsite, holders, roundTrip } = facts;
  return (
    (mark?.known !== undefined || typeof website === "string") &&
    warningOf(mark ?? {}) === undefined &&
    reportedWebsite === undefined &&
    holders >= MANY_HOLDERS &&
    (daysOpen(facts) ?? 0) >= OLD_DAYS &&
    typeof roundTrip === "bigint" &&
    roundTrip >= EASY
  );
}

function reports({ mark, reportedWebsite }: TokenFacts): Finding {
  const base = { id: "reports", title: "Reports" };
  if (mark === undefined) {
    return {
      ...base,
      level: "unknown",
      text: "The list of reported addresses cannot be read right now.",
    };
  }
  if (mark.report !== undefined) {
    return {
      ...base,
      level: "bad",
      text: "The issuer is on the public list of reported addresses, with evidence.",
    };
  }
  return reportedWebsite === undefined
    ? {
        ...base,
        level: "note",
        text: "Nobody has reported the issuer so far. That alone does not make it safe.",
      }
    : {
        ...base,
        level: "bad",
        text: `Its website, ${reportedWebsite}, is on the public list of reported websites, with evidence.`,
      };
}

function issuer(facts: TokenFacts): Finding {
  const { issuer: account, mark, website, reportedWebsite } = facts;
  const base = { id: "issuer", title: "Issuer" };
  if (account === null) {
    return {
      ...base,
      level: "bad",
      text: "The issuer account no longer exists, so nobody answers for this token.",
    };
  }
  if (mark?.known?.tags?.includes("do-not-use")) {
    return {
      ...base,
      level: "bad",
      text: `${mark.known.name} is the issuer, and its own project says not to use it.`,
    };
  }
  if (mark?.known !== undefined) {
    return {
      ...base,
      level: "ok",
      text: `It is issued by ${mark.known.name}, which is proven.`,
    };
  }
  if (reportedWebsite !== undefined) {
    return {
      ...base,
      level: "warn",
      text: "Its website was reported, so it is unclear who made this token.",
    };
  }
  if (typeof website === "string") {
    return {
      ...base,
      level: "ok",
      text: `${website} confirms this token. Make sure that is the website you have in mind.`,
    };
  }
  if (account === undefined || website === undefined) {
    return {
      ...base,
      level: "unknown",
      text: "Who issued it cannot be checked right now.",
    };
  }
  return {
    ...base,
    level: "warn",
    text: account.home_domain
      ? `It says it comes from ${account.home_domain}, but that website does not confirm it.`
      : "The issuer names no website, so it is unclear who made this token.",
  };
}

function sameName(facts: TokenFacts): Finding {
  const { code, holders, rival, namesakes, original } = facts;
  const base = { id: "same-name", title: "Same name" };
  if (code.toUpperCase() === XLM.code) {
    return {
      ...base,
      level: "bad",
      text: "The real XLM is Stellar's own coin and nobody issues it. This token only uses the name.",
      other: XLM,
    };
  }
  if (original !== undefined) {
    return {
      ...base,
      level: "bad",
      text: `The token many people know is written ${original.code}. This is another one with the same letters.`,
      other: original,
    };
  }
  if (rival === undefined) {
    return {
      ...base,
      level: "unknown",
      text: "Other tokens with this name cannot be checked right now.",
    };
  }
  if (rival === null) {
    return {
      ...base,
      level: "ok",
      text: namesakes
        ? `This is the ${code} with the most holders. There ${namesakes === 1 ? "is" : "are"} ${count(namesakes, "other token")} with the same name, so compare the issuer.`
        : `No other token is called ${code}.`,
    };
  }
  const isFarBigger = rival.holders >= Math.max(MANY_HOLDERS, holders * 100);
  return {
    ...base,
    level: isFarBigger ? "bad" : "warn",
    text: `The ${code} ${rival.name === undefined ? "of another issuer" : `of ${rival.name}`} has ${count(rival.holders, "holder")}. This one has ${holders.toLocaleString("en-US")}.`,
    other: { code, issuer: rival.issuer },
  };
}

function inCents(stroops: bigint): string {
  const cents = stroops / (USDC / 100n);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

function sale({ roundTrip, isBoughtFromIssuer }: TokenFacts): Finding {
  const base = { id: "sale", title: "Selling it again" };
  if (roundTrip === undefined) {
    return {
      ...base,
      level: "unknown",
      text: "The selling price cannot be checked right now.",
    };
  }
  if (roundTrip === null) {
    return isBoughtFromIssuer
      ? {
          ...base,
          level: "note",
          title: "Not traded here",
          text: "Tokens like this are bought from the issuer and given back to it.",
        }
      : {
          ...base,
          level: "bad",
          title: "Cannot be sold",
          text: "Nobody on the network's exchange sells it for 100 USDC and buys it back.",
        };
  }
  if (roundTrip >= EASY) {
    return {
      ...base,
      level: "ok",
      title: "Easy to sell again",
      text: "The gap between the buying and the selling price is small.",
    };
  }
  return {
    ...base,
    level: roundTrip >= HARD ? "warn" : "bad",
    title: "Hard to sell again",
    text: `${inCents(SPENT - roundTrip)} of every 100 USDC are lost right away. That usually means there are few buyers.`,
  };
}

/** Joins the parts of a sentence. */
export function listOf(parts: string[]): string {
  return new Intl.ListFormat("en-US").format(parts);
}

function control(facts: TokenFacts): Finding {
  const { flags } = facts;
  const base = { id: "control", title: "Issuer control" };
  const powers = issuerPowers(flags);
  if (powers.length > 0 && facts.admin === null && isIssuerLocked(facts)) {
    return {
      ...base,
      level: "note",
      text: `The issuer is locked, so nobody can ${listOf(powers)} anymore.`,
    };
  }
  if (powers.length > 0) {
    const isNormal = isEstablished(facts);
    return {
      ...base,
      level: isNormal ? "note" : "warn",
      text: `The issuer can ${listOf(powers)}. ${isNormal ? "That is common for tokens of regulated companies." : "That is a risk if you do not know the issuer."}`,
    };
  }
  return {
    ...base,
    level: "ok",
    text: flags.auth_immutable
      ? "The issuer cannot freeze balances, and that rule is locked."
      : "The issuer cannot freeze balances at the moment. That can still change.",
  };
}

/** The supply of a token whose issuer nobody can sign for anymore. */
function lockedSupply(facts: TokenFacts): Finding {
  const { admin } = facts;
  const base = { id: "supply", title: "Supply" };
  if (admin === undefined) {
    return {
      ...base,
      level: "unknown",
      text: "The issuer is locked, but whether somebody else can make more cannot be checked right now.",
    };
  }
  if (admin === null) {
    return {
      ...base,
      level: "ok",
      text: "It is locked. Nobody can sign for the issuer anymore, so no new tokens can be made.",
    };
  }
  const kind = admin.address.startsWith("C") ? "contract" : "account";
  return {
    ...base,
    level: admin.isKnown || isEstablished(facts) ? "note" : "warn",
    text: `The issuer is locked, but one ${kind} can still make more:`,
    who: admin.address,
  };
}

function supply(facts: TokenFacts): Finding {
  const base = { id: "supply", title: "Supply" };
  if (facts.issuer === undefined) {
    return {
      ...base,
      level: "unknown",
      text: "Whether more can be made cannot be checked right now.",
    };
  }
  // new tokens are made by a payment from the issuer. Whoever kept the key
  // of a closed account can open it again and go on
  if (isIssuerLocked(facts)) {
    return lockedSupply(facts);
  }
  return isEstablished(facts)
    ? {
        ...base,
        level: "note",
        text: "The issuer can make more. That is common for tokens whose supply follows a reserve.",
      }
    : {
        ...base,
        level: "warn",
        text: "The issuer can make more at any time, and that can push the price down.",
      };
}

function age(facts: TokenFacts): Finding {
  const base = { id: "age", title: "Age" };
  const days = daysOpen(facts);
  if (days === undefined) {
    return {
      ...base,
      level: "unknown",
      text: "When the issuer account was opened is not known.",
    };
  }
  if (days < YOUNG_DAYS) {
    return {
      ...base,
      level: "warn",
      text: `The issuer account was opened only ${count(days, "day")} ago.`,
    };
  }
  const span =
    days < 2 * OLD_DAYS
      ? count(Math.floor(days / 30.44), "month")
      : count(Math.floor(days / 365.25), "year");
  return { ...base, level: "ok", text: `The issuer account is ${span} old.` };
}

/** Turns facts into plain statements, the most serious first. */
export function judge(facts: TokenFacts): Finding[] {
  return [reports, issuer, sameName, sale, control, supply, age]
    .map((check) => check(facts))
    .toSorted((a, b) => RANK[a.level] - RANK[b.level]);
}

export interface Verdict {
  level: "bad" | "warn" | "ok";
  title: string;
  text: string;
}

const MOST_UNKNOWN = 2;

export function verdictOf(findings: Finding[]): Verdict {
  const found = (level: Level) =>
    findings.filter((finding) => finding.level === level).length;
  const [bad, warn, unknown] = [found("bad"), found("warn"), found("unknown")];
  if (bad > 0) {
    return {
      level: "bad",
      title: "There are danger signs",
      text: `We found ${count(bad, "serious thing")}. Read ${bad === 1 ? "it" : "them"} before you trust this token.`,
    };
  }
  if (warn > 0) {
    return {
      level: "warn",
      title: "Be careful",
      text: `There ${warn === 1 ? "is" : "are"} ${count(warn, "thing")} to understand first.`,
    };
  }
  if (unknown > MOST_UNKNOWN) {
    return {
      level: "warn",
      title: "Not enough data",
      text: `${count(unknown, "check")} could not be done right now.`,
    };
  }
  return {
    level: "ok",
    title: "No danger signs",
    text: "Everything that can be checked looks fine. The price can still fall.",
  };
}
