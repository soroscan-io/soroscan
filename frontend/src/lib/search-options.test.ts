import { expect, test } from "vitest";
import { NO_LABELS, type Labels } from "./labels";
import { USDC, WELL_KNOWN } from "./market";
import { optionsFor } from "./search-options";

const KRAKEN = "GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM";
const ROUTER = "CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH";
const OTHER = "GAUARSA42RVRSJFA5LXOV5CH73IAANJEQ3NJA2HQADEWNTGSOUZSPNJU";

const source = "https://example.com/proof";
const LABELS: Labels = {
  names: new Map([
    [OTHER, { name: "Friends of Kraken", kind: "service", source }],
    [KRAKEN, { name: "Kraken", kind: "exchange", source }],
    [ROUTER, { name: "Soroswap router", kind: "protocol", source }],
  ]),
  reports: new Map(),
};

const read = (text: string, labels = LABELS) =>
  optionsFor(text, labels, [USDC]);

test("something exact has one meaning", () => {
  expect(read(KRAKEN)).toEqual({
    options: [{ type: "account", value: KRAKEN }],
  });
});

test("a place in a ledger leads to its transaction", () => {
  const found = { options: [{ type: "tx", value: "38115806-122" }] };
  expect(read("38115806-122")).toEqual(found);
  expect(read(" 38115806-122\n")).toEqual(found);
  expect(read("38115806-122-1").options).toEqual([]);
});

test("a name leads to its address before any token of that name", () => {
  expect(read("kraken")).toEqual({
    options: [
      { type: "account", value: KRAKEN },
      { type: "account", value: OTHER },
      { type: "asset", value: "KRAKEN" },
    ],
  });
  expect(read("Soroswap Router")).toEqual({
    options: [{ type: "contract", value: ROUTER }],
  });
});

test("a project comes before the names of its addresses", () => {
  const project = {
    id: "kraken-exchange",
    name: "The Kraken",
    kind: "exchange",
    about: "People buy and sell here.",
    tokens: [],
    addresses: [KRAKEN],
  };
  const labels = { ...LABELS, projects: new Map([[project.id, project]]) };
  expect(read("kraken", labels)).toEqual({
    options: [
      { type: "project", value: "kraken-exchange" },
      { type: "account", value: KRAKEN },
      { type: "account", value: OTHER },
      { type: "asset", value: "KRAKEN" },
    ],
  });
  // no token can have a space in its name
  expect(read("the kraken", labels).options).toEqual([
    { type: "project", value: "kraken-exchange" },
  ]);
  // an address says exactly what is meant
  expect(read(KRAKEN, labels).options).toHaveLength(1);

  const coin = { ...project, id: "usdc", name: "USDC" };
  expect(
    read("usdc", { ...LABELS, projects: new Map([[coin.id, coin]]) }).options,
  ).toEqual([
    { type: "asset", value: `USDC-${USDC.issuer}` },
    { type: "project", value: "usdc" },
    { type: "asset", value: "USDC" },
  ]);
});

test("the well known token comes before all that share its name", () => {
  expect(read("usdc")).toEqual({
    options: [
      { type: "asset", value: `USDC-${USDC.issuer}` },
      { type: "asset", value: "USDC" },
    ],
  });
  expect(read("yUSDC")).toEqual({
    options: [{ type: "asset", value: "yUSDC" }],
  });
});

test("a well known token is found whatever capitals its name is typed in", () => {
  const known = WELL_KNOWN.find(({ code }) => code === "yXLM")!;
  const first = { type: "asset", value: `yXLM-${known.issuer}` };
  const readKnown = (text: string) =>
    optionsFor(text, NO_LABELS, WELL_KNOWN).options;

  expect(readKnown("yxlm")).toEqual([first, { type: "asset", value: "yXLM" }]);
  // these capitals may be meant, so the tokens that have them follow
  expect(readKnown("YXLM")).toEqual([first, { type: "asset", value: "YXLM" }]);
});

test("a reported website is said to be one, whatever else is wrong", () => {
  const report = { note: "Asks for the recovery phrase.", source };
  const labels = { ...LABELS, domains: new Map([["bad.example", report]]) };
  const website = { domain: "bad.example", ...report };
  for (const text of [
    "bad.example",
    "https://www.bad.example/claim",
    "alice*bad.example",
  ]) {
    expect(read(text, labels)).toEqual({ options: [], website });
  }
  // an address in the same text still has its page
  expect(read(`https://bad.example/?to=${KRAKEN}`, labels)).toEqual({
    options: [{ type: "account", value: KRAKEN, network: "mainnet" }],
    website,
  });
  expect(read("good.example", labels)).toEqual({
    options: [],
    problem: { kind: "unknown" },
  });
});

test("nothing to go to comes with the reason", () => {
  expect(read("hello world")).toEqual({
    options: [],
    problem: { kind: "unknown" },
  });
  expect(read(KRAKEN.slice(0, -1), NO_LABELS).problem?.kind).toBe("length");
});
