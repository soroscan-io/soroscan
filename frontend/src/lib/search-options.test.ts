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

test("nothing to go to comes with the reason", () => {
  expect(read("hello world")).toEqual({
    options: [],
    problem: { kind: "unknown" },
  });
  expect(read(KRAKEN.slice(0, -1), NO_LABELS).problem?.kind).toBe("length");
});
