import { expect, test } from "vitest";
import type { Labels, Project } from "@/lib/labels";
import { searchIn } from "./project-search";

const ROUTER = "CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK";
const CIRCLE = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const UNKNOWN = "GDUKMGUGDZQK6YHYA5Z6AY2G4XDSZPSZ3SW5UN3ARVMO6QSRDWP5YLEX";

const names: Labels["names"] = new Map(
  Object.entries({
    [ROUTER]: { name: "Aquarius AMM router", project: "aquarius" },
    [CIRCLE]: { name: "Circle issuer", project: "circle" },
    CPOOL: { name: "Blend USDC pool", project: "blend" },
    GOTHER: { name: "Another one" },
  }).map(([address, entry]) => [
    address,
    { kind: "service", source: "https://list.example", ...entry },
  ]),
);

const project = (
  name: string,
  kind: string,
  about: string,
  rest?: Partial<Project>,
): Project => ({
  id: name.toLowerCase().replace(/[^a-z]+/g, "-"),
  name,
  kind,
  about,
  tokens: [],
  addresses: ["GOTHER"],
  ...rest,
});

const AQUARIUS = project(
  "Aquarius",
  "defi",
  "Swap tokens at the best price, and be rewarded for lending them out.",
  {
    website: "https://www.aqua.network/pools",
    tokens: [{ code: "AQUA", issuer: "GOTHER" }],
    addresses: ["GOTHER", ROUTER],
  },
);
const BLEND = project(
  "Blend",
  "defi",
  "People lend their tokens here for interest.",
  {
    addresses: ["CPOOL"],
  },
);
const CIRCLE_ITSELF = project(
  "Circle",
  "stablecoin",
  "It issues dollars that can be swapped back at any time.",
  {
    tokens: [
      { code: "USDC", issuer: CIRCLE },
      { code: "EURC", issuer: CIRCLE },
    ],
    addresses: [CIRCLE],
  },
);
const MONTREAL = project(
  "Caf\u00e9 de Montr\u00e9al",
  "wallet",
  "Pay for a coffee with your phone.",
);
const LI_FI = project("LI.FI", "bridge", "Brings tokens to other networks.");
const SUSHI = project("SushiSwap", "defi", "Trade one token for another.");

const LIST = [LI_FI, SUSHI, MONTREAL, CIRCLE_ITSELF, BLEND, AQUARIUS];
const search = searchIn(LIST, names);

/** Those that a text finds, the best first. */
function found(text: string): string[] {
  return [...search.find(text).hits]
    .toSorted(([, a], [, b]) => a.misfit - b.misfit)
    .map(([id]) => id);
}

test.each([
  ["its name", "aquarius", ["aquarius"]],
  ["the beginning of it", "aq", ["aquarius"]],
  ["a part of it", "uari", ["aquarius"]],
  ["the name without its dot", "lifi", ["li-fi"]],
  ["the name with a space in it", "sushi swap", ["sushiswap"]],
  ["the name without its accents", "cafe montreal", ["caf-de-montr-al"]],
  ["a token", "eurc", ["circle"]],
  ["its kind", "stablecoin", ["circle"]],
  ["its group", "infrastructure", ["li-fi"]],
  ["a word of its sentence", "coffee", ["caf-de-montr-al"]],
  ["the name of an address", "amm router", ["aquarius"]],
  ["its website", "aqua.network", ["aquarius"]],
  ["a link to it", "https://aqua.network/swap?from=XLM", ["aquarius"]],
  ["a link without its beginning", "www.aqua.network/swap", ["aquarius"]],
  ["a link to its app", "https://app.aqua.network/pools", ["aquarius"]],
  ["the website of its docs", "Docs.Aqua.network", ["aquarius"]],
  ["one of its contracts", ` ${ROUTER.toLowerCase()}`, ["aquarius"]],
  ["the issuer of its token", CIRCLE, ["circle"]],
  ["its token with the issuer", `EURC-${CIRCLE}`, ["circle"]],
])("a project is found by %s", (_, text, expected) => {
  expect(found(text)).toEqual(expected);
});

test.each(["myaqua.network", "https://aqua.network.example/claim"])(
  "a website that only looks like its own leads to no project: %s",
  (text) => {
    expect(found(text)).toEqual([]);
  },
);

const isWhole = (text: string) => search.find(text).isWhole;

test("every word has to fit something, as long as that is possible", () => {
  expect(found("swapped dollars")).toEqual(["circle"]);
  expect(isWhole("swapped dollars")).toBe(true);
  expect(isWhole(ROUTER)).toBe(true);
  expect(found(UNKNOWN)).toEqual([]);
});

test("where no project has all of the words, those with the most are found", () => {
  expect(found("swapped dollars volcano")).toEqual(["circle"]);
  expect(isWhole("swapped dollars volcano")).toBe(false);
  expect(found("circle coffee")).toEqual(["circle", "caf-de-montr-al"]);
  expect(isWhole("circle coffee")).toBe(false);
  expect(found("volcano")).toEqual([]);
  expect(isWhole("volcano")).toBe(false);
});

test("capitals, accents and signs make no difference", () => {
  expect(found("CAF\u00c9,  montr\u00c9al!")).toEqual(["caf-de-montr-al"]);
  // typed on a keyboard that puts the accent beside the letter
  expect(found("cafe\u0301")).toEqual(["caf-de-montr-al"]);
});

test("a short text only fits where a name begins", () => {
  expect(found("c").toSorted()).toEqual(["caf-de-montr-al", "circle"]);
  expect(found("us")).toEqual(["circle"]);
  expect(found("er")).toEqual([]);
});

test("names go before tokens, those before kinds, and sentences come last", () => {
  const all = [
    project("A", "wallet", "A paybase of its own."),
    project("B", "wallet", "It has a base."),
    project("C", "base", "It does something."),
    project("The Base", "wallet", "It does something."),
    project("Coinbase", "wallet", "It does something."),
    project("D", "wallet", "It does something.", {
      tokens: [{ code: "BASE", issuer: "GOTHER" }],
    }),
    project("Basecamp", "wallet", "It does something."),
    project("Base", "wallet", "It does something."),
  ];
  // a sentence is read word by word, which leaves out the first one
  const { hits } = searchIn(all, names).find("base");
  expect(
    [...hits].toSorted(([, a], [, b]) => a.misfit - b.misfit).map(([id]) => id),
  ).toEqual(["base", "basecamp", "d", "the-base", "coinbase", "c", "b"]);
});

test("what does not fit exactly goes after what does", () => {
  expect(found("swap")).toEqual(["sushiswap", "aquarius", "circle"]);
  expect(found("dollar")).toEqual(["circle"]);
});

test("a word fits in each of its forms, also half typed", () => {
  const swaps = found("swap");
  for (const word of ["swaps", "swapp", "swappi", "swapping"]) {
    expect(found(word)).toEqual(swaps);
  }
  expect(found("tokenized")).toEqual(found("token"));
});

test("words of the trade find what the list says in plain words", () => {
  expect(found("dex")).toEqual(["sushiswap", "aquarius", "circle"]);
  expect(found("loans")).toEqual(["blend", "aquarius"]);
  expect(found("yield")).toEqual(["blend"]);
  expect(found("cross-chain")).toEqual(["li-fi"]);
  expect(found("ethereum")).toEqual(["li-fi"]);
  expect(found("on-ramp")).toEqual(["caf-de-montr-al"]);
  // before the word is finished
  expect(found("loa")).toEqual(["blend", "aquarius"]);
});

test("a word that sets no project apart rules none out", () => {
  for (const text of ["where can I get interest", "best place for loans"]) {
    expect(isWhole(text)).toBe(true);
  }
  expect(found("where can I get interest")).toEqual(["blend"]);
  expect(found("lending protocol")).toEqual(found("lending"));
  // it can be one that is still being typed
  expect(found("lending pro")).toEqual(found("lending"));
  // alone it is what somebody looks for
  expect(found("best")).toEqual(["aquarius"]);
});

test("only what a list does not show is given as the reason", () => {
  const reasonFor = (text: string, id: string) =>
    search.find(text).hits.get(id)?.because;
  expect(reasonFor("usdc", "circle")).toEqual({ what: "Token", text: "USDC" });
  expect(reasonFor("router", "aquarius")).toEqual({
    what: "Contract",
    text: "Aquarius AMM router",
  });
  expect(reasonFor(ROUTER, "aquarius")).toEqual({
    what: "Contract",
    text: "Aquarius AMM router",
  });
  expect(reasonFor(CIRCLE, "circle")).toEqual({
    what: "Account",
    text: "Circle issuer",
  });
  expect(reasonFor("aqua.network", "aquarius")).toEqual({
    what: "Website",
    text: "aqua.network",
  });
  expect(reasonFor("aqua", "aquarius")).toBeUndefined();
  expect(reasonFor("swap", "aquarius")).toBeUndefined();
});

test("the names of addresses only count where nothing else fits", () => {
  // Blend has a pool of it
  expect(found("usdc")).toEqual(["circle"]);
  expect(found("usdc pool")).toEqual(["blend"]);
});

test("what fits is marked, a name by any of its letters", () => {
  const marked = (text: string, shown: string, isName?: boolean) =>
    search
      .find(text)
      .marksIn(shown, isName)
      .map(([start, end]) => shown.slice(start, end));
  expect(marked("swap", SUSHI.name, true)).toEqual(["Swap"]);
  expect(marked("swapping", AQUARIUS.about)).toEqual(["Swap"]);
  expect(marked("best tokens", AQUARIUS.about)).toEqual(["tokens"]);
  expect(marked("loan", AQUARIUS.about)).toEqual(["lend"]);
  expect(marked("montreal", MONTREAL.name, true)).toEqual(["Montr\u00e9al"]);
  // two words that meet
  expect(marked("sushi swap", SUSHI.name, true)).toEqual(["SushiSwap"]);
  // a letter is no reason to mark half of a sentence
  expect(marked("p", AQUARIUS.about)).toEqual([]);
  expect(marked(ROUTER, AQUARIUS.about)).toEqual([]);
});

test.each([
  ["aquarus", "Aquarius"],
  ["AQUARUIS", "Aquarius"],
  ["belnd", "Blend"],
  ["circel usdc", "Circle usdc"],
  ["susihswap", "SushiSwap"],
  ["sushiswp", "SushiSwap"],
  ["intrest", "interest"],
  ["montrael", "Montr\u00e9al"],
  // the slip is in the word that tells nothing
  ["lending protcol", "lending"],
  // the other word fits nothing either way
  ["volcano intrest", "volcano interest"],
])("%s is taken for %s", (text, meant) => {
  expect(isWhole(text)).toBe(false);
  expect(search.correct(text)).toBe(meant);
});

test.each([
  ["nothing like it", "volcano"],
  ["two slips in a short word", "bledn's"],
  ["a word too short for a guess", "blnd"],
  ["another first letter", "klend"],
  ["a word that is right", "blend"],
  ["right words that nobody has together", "circle coffee"],
  ["a slip that leads no further", "circle cofee"],
  ["a slip in a word that tells nothing", "stellarx"],
  ["an address", UNKNOWN],
])("%s is not corrected", (_, text) => {
  expect(search.correct(text)).toBeUndefined();
});

test("the short name of the fund finds those that it paid for", () => {
  const award = { program: "scf-build", round: "#1", source: "https://a.test" };
  const paid = searchIn([{ ...LI_FI, funding: [award] }, SUSHI, BLEND], names);
  expect([...paid.find("SCF").hits]).toEqual([
    [
      LI_FI.id,
      {
        misfit: 5,
        because: { what: "Funded by", text: "Stellar Community Fund" },
      },
    ],
  ]);
});
