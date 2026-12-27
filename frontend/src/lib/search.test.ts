import { expect, test } from "vitest";
import {
  classifySearch,
  isExact,
  readId,
  searchTargetPath,
  secretIn,
} from "./search";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const M =
  "MABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDANXR2";
const C = "CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L";
const SECRET = "SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X";
const POOL = "LADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQPEA4";
const HASH = "A2B4C6D8E0A2B4C6D8E0A2B4C6D8E0A2B4C6D8E0A2B4C6D8E0A2B4C6D8E0A2B4";
const hash = HASH.toLowerCase();

const account = { type: "account", value: G };
const contract = { type: "contract", value: C };
const tx = { type: "tx", value: hash };
const token = { type: "asset", value: `USDC-${G}` };
const ledger = { type: "ledger", value: "66198700" };

function problemWith(text: string) {
  const target = classifySearch(text);
  return target.type === "unknown" ? target.problem.kind : target;
}

test("classifies account, muxed, and contract strkeys", () => {
  expect(classifySearch(G)).toEqual(account);
  expect(classifySearch(M)).toEqual({ type: "account", value: M });
  expect(classifySearch(C)).toEqual(contract);
});

test("classifies transaction hashes case-insensitively and ledgers numerically", () => {
  expect(classifySearch(HASH)).toEqual(tx);
  expect(classifySearch(`0x${HASH}`)).toEqual(tx);
  expect(classifySearch("66198700")).toEqual(ledger);
});

test("takes an address the way it was copied", () => {
  for (const text of [
    `  ${G}  `,
    G.toLowerCase(),
    `${G.slice(0, 30)}\n${G.slice(30)}`,
    `${G.slice(0, 20)}\u200b${G.slice(20)}`,
    `"${G}"`,
    `address: ${G}`,
    `please look at ${G}, thanks`,
  ]) {
    expect(classifySearch(text)).toEqual(account);
  }
});

test("takes a ledger the way people write numbers", () => {
  for (const text of [
    "66,198,700",
    "66.198.700",
    "66 198 700",
    "#66198700",
    "ledger 66198700",
    "Ledger: 66,198,700",
    "block #66198700",
    "066198700",
  ]) {
    expect(classifySearch(text)).toEqual(ledger);
  }
});

test("takes a token by its issuer, by its short name, or as XLM", () => {
  for (const text of [
    `USDC-${G}`,
    `USDC:${G}`,
    `USDC-${G}-1`,
    `USDC:${G.toLowerCase()}`,
  ]) {
    expect(classifySearch(text)).toEqual(token);
  }
  for (const text of ["XLM", "xlm", "native", "Lumens"]) {
    expect(classifySearch(text)).toEqual({ type: "asset", value: "XLM" });
  }
  expect(classifySearch("$yUSDC")).toEqual({ type: "asset", value: "yUSDC" });
});

test("takes the identifier out of a link, and the network it is on", () => {
  const mainnet = { network: "mainnet" };
  const testnet = { network: "testnet" };
  expect(classifySearch(`https://explorer.example/public/tx/${hash}`)).toEqual({
    ...tx,
    ...mainnet,
  });
  expect(
    classifySearch(`https://explorer.example/testnet/account/${G}?page=2#top`),
  ).toEqual({ ...account, ...testnet });
  expect(
    classifySearch(`http://localhost:4173/contract/${C}?network=futurenet`),
  ).toEqual({ ...contract, network: "futurenet" });
  expect(classifySearch(`https://testnet.soroscan.io/ledger/66198700`)).toEqual(
    { ...ledger, ...testnet },
  );
  expect(
    classifySearch(`https://explorer.example/public/asset/USDC-${G}-2`),
  ).toEqual({ ...token, ...mainnet });
  expect(classifySearch(`web+stellar:pay?destination=${G}&amount=10`)).toEqual(
    account,
  );
  // nothing here says which network is meant
  expect(classifySearch(`explorer/account/${G}`)).toEqual(account);
});

test("takes it out of a sentence, and out of an address with its network", () => {
  expect(classifySearch(`I sent it to ${G}.`)).toEqual(account);
  expect(classifySearch(`is **${C}** safe?`)).toEqual(contract);
  expect(classifySearch(`the hash was ${hash}!`)).toEqual(tx);
  expect(classifySearch(`stellar:${G}`)).toEqual(account);
  expect(classifySearch(`stellar:pubnet:${G}`)).toEqual(account);
  expect(classifySearch(`stellar:testnet:${G}`)).toEqual({
    ...account,
    network: "testnet",
  });
});

test("a number in a link is only a ledger where the link says so", () => {
  expect(classifySearch("https://explorer.example/page/2").type).toBe(
    "unknown",
  );
});

test("a secret key leads nowhere and is not handed on", () => {
  for (const text of [
    SECRET,
    SECRET.toLowerCase(),
    // one wrong character does not make it safe to show
    SECRET.slice(0, -1) + "Y",
    `my key is ${SECRET} for ${G}`,
    `https://soroscan.io/account/${SECRET}`,
    `${SECRET.slice(0, 20)} ${SECRET.slice(20)}`,
  ]) {
    expect(classifySearch(text)).toEqual({
      type: "unknown",
      value: "",
      problem: { kind: "secret" },
    });
  }
});

test("only what nobody may ever see counts as a secret", () => {
  const phrase = Array.from({ length: 12 }, () => "abandon").join(" ");
  expect(secretIn(`my key is ${SECRET}`)).toEqual({ kind: "secret" });
  expect(secretIn(phrase)).toEqual({ kind: "phrase" });
  for (const text of [G, G.slice(1), POOL, "abandon", ""]) {
    expect(secretIn(text)).toBeUndefined();
  }
});

test("tells what is wrong with something that is almost right", () => {
  expect(problemWith(G.slice(0, -1) + "A")).toBe("typo");
  expect(problemWith(G.slice(0, -1))).toBe("length");
  expect(problemWith(`${G}A`)).toBe("length");
  expect(problemWith(G.slice(0, 14))).toBe("length");
  expect(problemWith(G.replace("O", "0"))).toBe("characters");
  expect(problemWith(M.slice(0, -1) + "A")).toBe("typo");
  expect(problemWith(hash.slice(1))).toBe("length");
  expect(problemWith(`g${hash.slice(1)}`)).toBe("characters");
  expect(problemWith("GADQ...OZPI")).toBe("shortened");
  expect(problemWith("GADQ\u2026OZPI")).toBe("shortened");
  expect(problemWith("99999999999")).toBe("too-high");
});

test("knows what exists but has no page", () => {
  expect(problemWith(POOL)).toBe("pool");
  expect(problemWith(`https://explorer.example/liquidity-pool/${hash}`)).toBe(
    "pool",
  );
  expect(problemWith(`00000000${hash}`)).toBe("claimable");
  expect(
    problemWith("TADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQPE5Z"),
  ).toBe("signer");
  expect(problemWith("alice*lobstr.co")).toBe("name");
  expect(problemWith("0x52908400098527886E0F7030069857D2E4169EE7")).toBe(
    "ethereum",
  );
});

test("does not mistake a sentence for a recovery phrase", () => {
  const words = Array.from({ length: 12 }, () => "abandon").join(" ");
  expect(problemWith(words)).toBe("phrase");
  expect(problemWith(`${words} abandon`)).toBe("unknown");
  expect(
    problemWith("what is the fee of a payment on this network right now ok"),
  ).toBe("unknown");
});

test("gives up on everything else", () => {
  for (const text of [
    "hello world",
    "",
    "about-us",
    "???",
    "a@b.example",
    "can you show me who created this contract and when",
  ]) {
    expect(problemWith(text)).toBe("unknown");
  }
});

test("an identifier for a page has to be written exactly", () => {
  expect(readId(G)).toEqual(account);
  expect(readId(C)).toEqual(contract);
  expect(readId(hash)).toEqual(tx);
  expect(readId("66198700")).toEqual(ledger);
  expect(readId(`USDC-${G}`)).toEqual(token);
  expect(readId("XLM")).toEqual({ type: "asset", value: "XLM" });
  for (const text of [
    G.toLowerCase(),
    `${G} `,
    HASH,
    "066198700",
    "66,198,700",
    `USDC:${G}`,
    "4294967296",
    "USDC",
    "xlm",
    "",
  ]) {
    expect(readId(text)).toBeUndefined();
  }
});

test("a page takes everything that the search sends to it", () => {
  // or the two would send a reader back and forth for ever
  for (const text of [
    G.toLowerCase(),
    M,
    C,
    HASH,
    "1234".repeat(16),
    "#66,198,700",
    "0",
    "4294967295",
    `usdc:${G}`,
    "native",
  ]) {
    const target = classifySearch(text);
    expect(readId(target.value)).toEqual(target);
  }
});

test("a token named without its issuer can be many", () => {
  expect(isExact({ type: "asset", value: "USDC" })).toBe(false);
  expect(isExact({ type: "asset", value: `USDC-${G}` })).toBe(true);
  expect(isExact({ type: "asset", value: "XLM" })).toBe(true);
  expect(isExact({ type: "account", value: G })).toBe(true);
});

test("maps targets to routes", () => {
  expect(searchTargetPath({ type: "tx", value: "ab" })).toBe("/tx/ab");
  expect(searchTargetPath({ type: "ledger", value: "5" })).toBe("/ledger/5");
  expect(searchTargetPath({ type: "asset", value: "USDC" })).toBe(
    "/asset/USDC",
  );
  expect(searchTargetPath(classifySearch("hello world"))).toBeNull();
});
