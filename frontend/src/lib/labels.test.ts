import { afterEach, expect, test, vi } from "vitest";
import { fetchLabels, findNames, kindOf } from "./labels";

const KRAKEN = "GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM";
const OTHER = "GAUARSA42RVRSJFA5LXOV5CH73IAANJEQ3NJA2HQADEWNTGSOUZSPNJU";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answerWith(body: unknown, status = 200) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return Response.json(body, { status });
  });
  return asked;
}

const known = {
  name: "Kraken",
  kind: "exchange",
  source: "https://support.kraken.com/deposits",
};
const report = {
  note: "Took money for a room that does not exist.",
  source: "https://github.com/soroscan-io/address-labels/issues/7",
};

test("one file holds every name and every report", async () => {
  const asked = answerWith({
    names: [{ address: KRAKEN, ...known }],
    reports: [{ address: OTHER, ...report }],
  });
  const { names, reports } = await fetchLabels("mainnet");
  expect([...names]).toEqual([[KRAKEN, known]]);
  expect([...reports]).toEqual([[OTHER, report]]);
  expect(asked).toEqual([
    "https://soroscan-io.github.io/address-labels/labels.json",
  ]);
});

test("an entry that cannot be shown safely is left out", async () => {
  answerWith({
    names: [
      { address: KRAKEN, ...known, source: "javascript:alert(1)" },
      { address: KRAKEN, name: "Kraken", kind: "exchange" },
      { ...known },
      null,
      "Kraken",
    ],
    reports: [{ address: OTHER, ...report, note: 7 }],
  });
  const { names, reports } = await fetchLabels("mainnet");
  expect(names.size).toBe(0);
  expect(reports.size).toBe(0);
});

test.each([
  [{ message: "Not found" }, 404],
  [{ names: [] }, 200],
  [{ names: "none", reports: [] }, 200],
  [{ names: [], reports: "none" }, 200],
])("an answer without the list is an error: %j", async (body, status) => {
  answerWith(body, status);
  await expect(fetchLabels("mainnet")).rejects.toThrow();
});

test("other networks have no list, so none is asked for", async () => {
  const asked = answerWith({});
  expect((await fetchLabels("testnet")).names.size).toBe(0);
  expect((await fetchLabels("futurenet")).reports.size).toBe(0);
  expect(asked).toEqual([]);
});

test("a known kind says more than that something is a contract", () => {
  const router = "CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK";
  expect(kindOf(KRAKEN, known)).toBe("Exchange");
  expect(kindOf(KRAKEN)).toBeUndefined();
  expect(kindOf(router)).toBe("Contract");
  expect(kindOf(router, { ...known, kind: "protocol" })).toBe("Protocol");
});

test("names are found by any part of them, the beginning first", () => {
  const list = {
    names: new Map([
      [OTHER, { ...known, name: "Friends of Kraken" }],
      [KRAKEN, known],
    ]),
    reports: new Map(),
  };
  const namesOf = (text: string) =>
    findNames(list, text).map(({ name }) => name);
  expect(namesOf(" kraK ")).toEqual(["Kraken", "Friends of Kraken"]);
  expect(namesOf("friends")).toEqual(["Friends of Kraken"]);
  expect(namesOf("binance")).toEqual([]);
  expect(namesOf("k")).toEqual([]);
  expect(namesOf("  ")).toEqual([]);
});
