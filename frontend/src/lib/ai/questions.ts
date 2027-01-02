import { XLM } from "@/lib/market";

/** What a page is about, with what makes one question better than another. */
export type Topic =
  | { kind: "tx"; isFailed: boolean }
  | { kind: "contract"; isReported: boolean; isStopped: boolean }
  | { kind: "account"; isReported: boolean }
  | { kind: "asset"; code: string; issuer?: string; isReported: boolean }
  | { kind: "ledger" }
  | { kind: "project"; isStopped: boolean };

const STOPPED = "What is paused, and what still works?";

/** The two questions that a page offers, the most useful one first. */
export function questionsAbout(topic: Topic): string[] {
  switch (topic.kind) {
    case "tx":
      return topic.isFailed
        ? ["Why did this fail?", "Did it still cost anything?"]
        : ["What happened here?", "Who gained or lost what?"];
    case "contract":
      return [
        ...(topic.isReported ? ["Why was this contract reported?"] : []),
        ...(topic.isStopped ? [STOPPED] : []),
        "What does this contract do?",
        "Which functions are used most?",
      ].slice(0, 2);
    case "account":
      return topic.isReported
        ? ["Why was this account reported?", "Where did its money go?"]
        : ["What has this account been doing?", "Where does its money go?"];
    case "asset":
      if (topic.issuer === undefined && topic.code === XLM.code) {
        return [
          "What does a transaction cost now?",
          "How busy is Stellar right now?",
        ];
      }
      return [
        topic.isReported
          ? "Why was this token reported?"
          : "Who is behind this token?",
        "Can the issuer freeze it or take it back?",
      ];
    case "ledger":
      return ["What stands out in this ledger?", "Which contracts were used?"];
    case "project":
      return [
        ...(topic.isStopped ? [STOPPED] : []),
        "What does this project do?",
        "Which of its contracts is used the most?",
      ].slice(0, 2);
  }
}

/** For a page that offers none of its own. */
export const GENERAL_QUESTIONS = [
  "What is Soroban?",
  "How do trustlines work on Stellar?",
];
