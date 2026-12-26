import { expect, test } from "vitest";
import { hash } from "@stellar/stellar-sdk/base";
import { hexOf } from "./hex";
import { PHRASE_WORDS } from "./phrase-words";
import {
  explain,
  hasPhrase,
  hasSecret,
  pageWithoutIt,
  problemOf,
} from "./search-problem";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const SECRET = "SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X";

test("finds a secret key anywhere in a text, however it is broken up", () => {
  const groups = SECRET.match(/.{4}/g)!;
  for (const text of [
    SECRET,
    `is this safe: ${SECRET}?`,
    `${SECRET.slice(0, 9)}\n${SECRET.slice(9)}`,
    `Secret key ${SECRET.slice(0, 28)}\n${SECRET.slice(28)}`,
    `my key is ${groups.join(" ")} thanks`,
    groups.join("-"),
    `key ${groups.join("\u200b")}`,
    groups.join(" ").toLowerCase(),
  ]) {
    expect(hasSecret(text)).toBe(true);
  }
});

test("a long question is no secret key at any letter of it", () => {
  for (const question of [
    "What's the biggest payment this account made in the last month and who got it?",
    "Should I trust this token or is the issuer able to freeze my balance later?",
    "Show me the last ten payments of this account and the biggest one of them",
  ]) {
    const typed = Array.from(question, (_, at) => question.slice(0, at + 1));
    expect(typed.filter(hasSecret)).toEqual([]);
  }
});

test("does not see one where there is none", () => {
  for (const text of [
    G,
    `USDC-${G}`,
    `send it to ${G} soon`,
    "S",
    "what is a secret key and where do I find mine",
    `SAFE${G}`,
    // joined to one word, a part of each has the form of a valid key
    "USDC-GAB5WPXV3BFEGKK3B2AJ2OFBY7ULKBLCTXHWH3OB3UNTHPUS7G6OTVPP",
    "SCOP-GBP3QM32ZWC2IOATQEVGXGASF2VA67VYN3HYH37LY3I2W2YZICYW46EF",
  ]) {
    expect(hasSecret(text)).toBe(false);
  }
});

const PHRASE =
  "abandon ability able about above absent absorb abstract absurd abuse access accident";

test("finds a recovery phrase anywhere in a text", async () => {
  const numbered = PHRASE.split(" ").map((word, at) => `${at + 1}. ${word}`);
  for (const text of [
    PHRASE,
    PHRASE.toUpperCase(),
    `my words are ${PHRASE}, what now?`,
    numbered.join("\n"),
  ]) {
    await expect(hasPhrase(text)).resolves.toBe(true);
  }
});

const addressOf = (path: string) => {
  const { pathname, search, hash } = new URL(path, "https://soroscan.io");
  return { pathname, search, hash };
};

test("a secret is found in every part of a page address", () => {
  const plus = PHRASE.replaceAll(" ", "+");
  for (const [text, page] of [
    [SECRET, "/secret-key"],
    [encodeURIComponent(PHRASE), "/recovery-phrase"],
    [plus, "/recovery-phrase"],
  ]) {
    for (const path of [
      `/${text}`,
      `/tx/${text}`,
      `/?q=${text}`,
      `/account/${G}?tab=${text}&network=testnet`,
      `/#${text}`,
    ]) {
      expect(pageWithoutIt(addressOf(path)), path).toBe(page);
    }
  }
  for (const path of [
    "/",
    "/%zz",
    `/account/${G}?tab=history&network=testnet#top`,
    `/asset/USDC-${G}`,
    `/tx/${"ab".repeat(32)}`,
  ]) {
    expect(pageWithoutIt(addressOf(path)), path).toBeUndefined();
  }
});

test("a question of as many words is no recovery phrase", async () => {
  for (const text of [
    PHRASE.replace("access ", ""),
    "show what tokens this account holds and which ones have most value",
    "show last ten payments made this week into exchange wallets using usdc",
  ]) {
    await expect(hasPhrase(text)).resolves.toBe(false);
  }
  expect(problemOf(PHRASE).kind).toBe("phrase");
  expect(
    problemOf(
      "show what tokens this account holds and which ones have most value",
    ).kind,
  ).toBe("unknown");
});

test("the words are those of BIP-39, and the common ones are none of them", () => {
  const list = [...PHRASE_WORDS].map((word) => `${word}\n`).join("");
  expect(hexOf(hash(list))).toBe(
    "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda",
  );
  const common =
    "the and for from with are was has its how who which does did not";
  expect(common.split(" ").filter((word) => PHRASE_WORDS.has(word))).toEqual(
    [],
  );
});

test("says how many characters there should be", () => {
  expect(explain(problemOf(G.slice(1).padStart(57, "G")))).toEqual({
    title: "This address is too long",
    text: "It should have 56 characters, and it has 57. Copy it again from where it came from.",
  });
  expect(explain(problemOf("a2b4".repeat(15))).text).toContain(
    "It should have 64 characters, and it has 60.",
  );
});

test("names the service a name belongs to", () => {
  expect(explain(problemOf("alice*lobstr.co")).title).toBe(
    "This is a name from lobstr.co",
  );
});

test("never repeats what was typed where that could be a secret", () => {
  const { title, text } = explain(problemOf(SECRET));
  expect(title + text).not.toContain(SECRET.slice(0, 8));
});
