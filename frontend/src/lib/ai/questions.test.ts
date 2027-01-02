import { expect, test } from "vitest";
import { questionsAbout, type Topic } from "./questions";

const TOPICS: Topic[] = [
  { kind: "tx", isFailed: true },
  { kind: "tx", isFailed: false },
  { kind: "contract", isReported: false, isStopped: false },
  { kind: "contract", isReported: false, isStopped: true },
  { kind: "contract", isReported: true, isStopped: true },
  { kind: "account", isReported: false },
  { kind: "account", isReported: true },
  { kind: "asset", code: "XLM", isReported: false },
  { kind: "asset", code: "USDC", issuer: "G", isReported: false },
  { kind: "asset", code: "USDC", issuer: "G", isReported: true },
  { kind: "ledger" },
  { kind: "project", isStopped: false },
  { kind: "project", isStopped: true },
];

test.each(TOPICS)("offers two different questions about %o", (topic) => {
  expect(new Set(questionsAbout(topic)).size).toBe(2);
});

test("what went wrong is asked first", () => {
  const first = (topic: Topic) => questionsAbout(topic)[0];
  expect(first({ kind: "tx", isFailed: true })).toBe("Why did this fail?");
  expect(first({ kind: "contract", isReported: false, isStopped: true })).toBe(
    "What is paused, and what still works?",
  );
  expect(first({ kind: "contract", isReported: true, isStopped: true })).toBe(
    "Why was this contract reported?",
  );
});

test("a token that takes the name of XLM is asked about as a token", () => {
  expect(
    questionsAbout({
      kind: "asset",
      code: "XLM",
      issuer: "G",
      isReported: false,
    })[0],
  ).toBe("Who is behind this token?");
});
