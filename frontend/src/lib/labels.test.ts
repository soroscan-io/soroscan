import { afterEach, expect, test, vi } from "vitest";
import { resetFailoverState } from "./failover";
import {
  fetchLabels,
  findNames,
  findProjects,
  kindOf,
  listForm,
  NO_LABELS,
  projectOf,
  reportOfWebsite,
  warningOf,
  type Project,
  type Tag,
} from "./labels";

const KRAKEN = "GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM";
const OTHER = "GAUARSA42RVRSJFA5LXOV5CH73IAANJEQ3NJA2HQADEWNTGSOUZSPNJU";
const ROUTER = "CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK";

afterEach(() => {
  vi.unstubAllGlobals();
  resetFailoverState();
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
  source: "https://github.com/soroscan-io/directory/issues/7",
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
    "https://soroscan-io.github.io/directory/labels.json",
  ]);
});

test.each([
  ["directory", 1],
  ["address-labels", 2],
])("no warning is missed while the list is at /%s", async (place, asks) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url !== `https://soroscan-io.github.io/${place}/labels.json`) {
      // what a browser makes of the page that GitHub answers with
      throw new TypeError("Failed to fetch");
    }
    return Response.json({
      names: [],
      reports: [{ address: OTHER, ...report }],
      projects: [],
    });
  });
  const { reports } = await fetchLabels("mainnet");
  expect([...reports.keys()]).toEqual([OTHER]);
  expect(asked).toHaveLength(asks);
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

/** The list with these reports about websites. */
async function listWith(domains: unknown) {
  answerWith({
    names: [{ address: KRAKEN, ...known }],
    reports: [{ address: OTHER, ...report }],
    domains,
  });
  return fetchLabels("mainnet");
}

test("a report about a website that cannot be shown safely is left out", async () => {
  const { domains } = await listWith([
    { domain: "bad.example", ...report },
    { domain: "no-note.example", source: report.source },
    { domain: "no-link.example", ...report, source: "javascript:alert(1)" },
    { domain: 7, ...report },
    { address: OTHER, ...report },
    null,
    "bad.example",
  ]);
  expect([...domains!]).toEqual([["bad.example", report]]);
});

test.each([undefined, null, "none", { domain: "bad.example" }])(
  "a list with %j for websites still has everything else",
  async (domains) => {
    const labels = await listWith(domains);
    expect(labels.names.size).toBe(1);
    expect(labels.reports.size).toBe(1);
    expect(reportOfWebsite(labels, "bad.example")).toBeUndefined();
  },
);

test.each([
  "bad.example",
  "pay.bad.example",
  "a.b.c.bad.example",
  "BAD.Example",
  "bad.example.",
  "Pay.BAD.example.",
  "https://bad.example",
  "https://www.bad.example:8443/claim?to=1#now",
  "http://good.example@bad.example/",
  "bad.example/claim",
  "bad.example:443",
])("the report about bad.example covers %s", async (website) => {
  const labels = await listWith([{ domain: "bad.example", ...report }]);
  expect(reportOfWebsite(labels, website)).toEqual({
    domain: "bad.example",
    ...report,
  });
});

test.each([
  "",
  ".",
  "example",
  "notbad.example",
  "not-bad.example",
  "bad.example.com",
  "bad.examples",
  "badexample",
  "bad.example@good.example",
  "https://good.example/bad.example",
  "https://good.example?bad.example",
  "bad.example is bad",
  "javascript:alert(1)",
  "https://",
])("the report about bad.example does not cover %j", async (website) => {
  const labels = await listWith([{ domain: "bad.example", ...report }]);
  expect(reportOfWebsite(labels, website)).toBeUndefined();
});

test("a name with other letters is found in every way to write it", async () => {
  const domain = "xn--bcher-kva.example";
  const labels = await listWith([{ domain, ...report }]);
  for (const website of [
    domain,
    "XN--BCHER-KVA.example",
    "b\u00fccher.example",
    "B\u00dcCHER.EXAMPLE",
    "shop.b\u00fccher.example",
    "b\u00fccher\u3002example",
  ]) {
    expect(reportOfWebsite(labels, website)?.domain).toBe(domain);
  }
  // letters that only look the same make another name
  for (const website of ["bucher.example", "b\u03cbcher.example"]) {
    expect(reportOfWebsite(labels, website)).toBeUndefined();
  }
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
  expect(kindOf(KRAKEN, known)).toBe("Exchange");
  expect(kindOf(KRAKEN)).toBeUndefined();
  expect(kindOf(ROUTER)).toBe("Contract");
  expect(kindOf(ROUTER, { ...known, kind: "protocol" })).toBe("Protocol");
});

test.each<[string, Tag[], string]>([
  ["protocol", ["pool"], "Pool"],
  ["protocol", ["vault", "token"], "Vault"],
  ["protocol", ["old", "memo-required", "factory"], "Factory"],
  ["protocol", ["old"], "Protocol"],
  ["protocol", [], "Protocol"],
  ["service", ["treasury"], "Treasury"],
  ["service", ["memo-required"], "Service"],
  ["exchange", ["treasury"], "Exchange"],
  ["foundation", ["treasury"], "Foundation"],
  ["issuer", ["token"], "Issuer"],
])("a %s with %j is called %s", (kind, tags, word) => {
  expect(kindOf(ROUTER, { ...known, kind, tags })).toBe(word);
});

test.each([
  [
    ["pool", "old"],
    ["pool", "old"],
  ],
  [
    ["old", "pool"],
    ["old", "pool"],
  ],
  [
    ["old", "do-not-use"],
    ["old", "do-not-use"],
  ],
  [["shiny", 7, null, ["pool"], "Pool", " pool", "vault"], ["vault"]],
  [["constructor", "length", "0"], []],
  ["pool", undefined],
  [{ 0: "pool", length: 1 }, undefined],
  [null, undefined],
])("of the tags %j only %j are kept", async (tags, kept) => {
  answerWith({
    names: [{ address: ROUTER, ...known, tags }],
    reports: [],
  });
  const { names } = await fetchLabels("mainnet");
  expect(names.get(ROUTER)?.tags).toEqual(kept);
});

test.each<[Tag[] | undefined, boolean, string | undefined]>([
  [undefined, false, undefined],
  [["pool", "old", "memo-required"], false, undefined],
  [["old", "do-not-use"], false, "Do not use"],
  [["do-not-use"], true, "Reported"],
  [undefined, true, "Reported"],
])(
  "with the tags %j, reported %j, the warning is %j",
  (tags, isReported, word) => {
    const mark = {
      known: { ...known, tags },
      report: isReported ? report : undefined,
    };
    expect(warningOf(mark)).toBe(word);
  },
);

test("nobody is warned about an address that nobody knows", () => {
  expect(warningOf({})).toBeUndefined();
  expect(warningOf({ report })).toBe("Reported");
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

const lender = {
  id: "blend",
  name: "Blend",
  kind: "defi",
  about: "People lend and borrow tokens here, without a bank in between.",
  website: "https://www.blend.capital",
  docs: "https://docs.blend.capital",
  source_code: "https://github.com/blend-capital",
  tokens: [`BLND-${OTHER}`, `USDC-${OTHER}`],
};

/** The list with these projects, and three addresses, two of them of one. */
async function listOf(projects: unknown) {
  answerWith({
    names: [
      { address: ROUTER, ...known, name: "Blend pool", project: "blend" },
      { address: KRAKEN, ...known },
      { address: OTHER, ...known, name: "Blend", project: "blend" },
    ],
    reports: [],
    projects,
  });
  return fetchLabels("mainnet");
}

test("a project comes with everything that is known to be its own", async () => {
  const labels = await listOf([lender]);
  const { source_code: sourceCode, ...rest } = lender;
  expect([...labels.projects!]).toEqual([
    [
      "blend",
      {
        ...rest,
        sourceCode,
        tokens: [
          { code: "BLND", issuer: OTHER },
          { code: "USDC", issuer: OTHER },
        ],
        addresses: [ROUTER, OTHER],
      },
    ],
  ]);
  expect(projectOf(labels, ROUTER)?.name).toBe("Blend");
  expect(projectOf(labels, KRAKEN)).toBeUndefined();
  expect(projectOf(labels, "somebody else")).toBeUndefined();
});

test("every project gets its own addresses, in the order of the list", async () => {
  const ofProject = (address: string, project: unknown) => ({
    address,
    ...known,
    project,
  });
  answerWith({
    names: [
      ofProject(ROUTER, "lender"),
      ofProject(KRAKEN, "exchange"),
      ofProject(OTHER, "lender"),
      ofProject(`${OTHER}X`, "lender"),
    ],
    reports: [],
    projects: ["exchange", "lender", "nobody"].map((id) => ({
      ...lender,
      id,
    })),
  });
  const { projects } = await fetchLabels("mainnet");
  expect(
    [...projects!.values()].map(({ id, addresses }) => [id, addresses]),
  ).toEqual([
    ["exchange", [KRAKEN]],
    ["lender", [ROUTER, OTHER]],
  ]);
});

test.each([
  { website: "javascript:alert(1)" },
  { website: "http://www.blend.capital" },
  { website: " https://www.blend.capital" },
  { website: "https://[" },
  { website: 7 },
  { website: undefined },
])("a website that is no safe link is left out: %j", async (part) => {
  const { projects } = await listOf([{ ...lender, ...part }]);
  const project = projects!.get("blend")!;
  expect(project.website).toBeUndefined();
  expect(project.docs).toBe(lender.docs);
});

const PLACE = "https://soroscan-io.github.io/directory";
const LOGO = `${PLACE}/logos/blend.png`;

test.each([
  [LOGO, LOGO],
  [`${PLACE}/drafts/../logos/blend.png`, LOGO],
  [`${PLACE}/../other/blend.png`, undefined],
  [`${PLACE}/%2e%2e/other/blend.png`, undefined],
  [`${PLACE}/..\\other/blend.png`, undefined],
  [`${PLACE}-of-others/logos/blend.png`, undefined],
  ["https://soroscan-io.github.io@other.example/directory/a", undefined],
  ["https://www.blend.capital/logo.png", undefined],
  ["http://soroscan-io.github.io/directory/logos/blend.png", undefined],
  ["logos/blend.png", undefined],
  [7, undefined],
  [undefined, undefined],
])("for the logo %j a visitor loads %j", async (logo, loaded) => {
  const { projects } = await listOf([{ ...lender, logo }]);
  expect(projects!.get("blend")!.logo).toBe(loaded);
});

test("a token can have a logo of its own, from the same place", async () => {
  const [lent, other] = [`BLND-${OTHER}`, `USDC-${OTHER}`];
  const own = `${PLACE}/logos/${lent}.png`;
  const tokensWith = async (token_logos: unknown) => {
    const { projects } = await listOf([{ ...lender, token_logos }]);
    return projects!.get("blend")!.tokens;
  };
  expect(
    await tokensWith({ [lent]: own, [other]: "https://x.com/a.png" }),
  ).toEqual([
    { code: "BLND", issuer: OTHER, logo: own },
    { code: "USDC", issuer: OTHER },
  ]);
  for (const nothing of [undefined, null, [], "logo", { [lent]: 7 }]) {
    expect(await tokensWith(nothing)).toEqual([
      { code: "BLND", issuer: OTHER },
      { code: "USDC", issuer: OTHER },
    ]);
  }
});

test("every other link of a project has to be safe as well", async () => {
  const link = "data:text/html,hello";
  const { projects } = await listOf([
    { ...lender, docs: link, source_code: link },
  ]);
  const { website, docs, sourceCode } = projects!.get("blend")!;
  expect({ website, docs, sourceCode }).toEqual({ website: lender.website });
});

test("a token needs an issuer that is known to be of the project", async () => {
  const { projects } = await listOf([
    {
      ...lender,
      tokens: [
        `BLND-${OTHER}`,
        `BLND-${OTHER}`,
        `EURC-${KRAKEN}`,
        `BLND:${OTHER}`,
        `BLND-${OTHER.slice(0, -1)}A`,
        ROUTER,
        "XLM",
        "BLND",
        null,
      ],
    },
    { ...lender, id: "nothing", tokens: "BLND" },
  ]);
  expect(projects!.get("blend")!.tokens).toEqual([
    { code: "BLND", issuer: OTHER },
  ]);
  expect((await listOf([{ ...lender, tokens: {} }])).projects).toBeDefined();
});

test.each([
  { id: 7 },
  { id: "Blend" },
  { id: "blend--two" },
  { id: "../account" },
  { id: "b".repeat(41) },
  { name: " " },
  { name: 7 },
  { kind: null },
  { about: "" },
])("a project with %j is left out, and nothing leads to it", async (part) => {
  const broken = { ...lender, ...part };
  answerWith({
    names: [
      { address: ROUTER, ...known, project: broken.id },
      { address: OTHER, ...known, project: "whole" },
    ],
    reports: [],
    projects: [null, broken, { ...lender, id: "whole" }],
  });
  const labels = await fetchLabels("mainnet");
  expect([...labels.projects!.keys()]).toEqual(["whole"]);
  expect(labels.names.get(ROUTER)).toEqual(known);
  expect(labels.names.get(OTHER)?.project).toBe("whole");
});

test("a project without an address needs a proof that somebody paid for it", async () => {
  const award = {
    program: "scf-build",
    round: "#44",
    source: "https://fund.example/blend",
  };
  const read = async (part: object) => {
    answerWith({ names: [], reports: [], projects: [{ ...lender, ...part }] });
    return (await fetchLabels("mainnet")).projects?.get("blend");
  };
  expect(
    await read({
      funding: [
        award,
        null,
        { ...award, round: 44 },
        { ...award, source: "javascript:alert(1)" },
      ],
    }),
  ).toMatchObject({
    name: "Blend",
    addresses: [],
    tokens: [],
    funding: [award],
    isGone: undefined,
  });
  expect(await read({ funding: [award], gone: true })).toMatchObject({
    isGone: true,
  });
  expect(await read({ funding: [award], gone: "no" })).toMatchObject({
    isGone: undefined,
  });
  for (const funding of [
    undefined,
    [],
    {},
    "#44",
    [{ program: "scf-build" }],
  ]) {
    expect(await read({ funding })).toBeUndefined();
  }
});

test("a project without an address that exists is left out", async () => {
  answerWith({
    names: [{ address: `${ROUTER}X`, ...known, project: "blend" }],
    reports: [],
    projects: [lender],
  });
  expect((await fetchLabels("mainnet")).projects).toBeUndefined();
});

test.each([undefined, "none", [], ["blend"]])(
  "a list with %j for projects still has its names",
  async (projects) => {
    const labels = await listOf(projects);
    expect(labels.projects).toBeUndefined();
    expect(labels.names.size).toBe(3);
    expect(labels.names.get(ROUTER)?.project).toBeUndefined();
  },
);

test("projects are found by their name, as addresses are", () => {
  const named = (name: string): [string, Project] => [
    name,
    { ...lender, id: name, name, tokens: [], addresses: [ROUTER] },
  ];
  const projects = new Map(["Liquid Blend", "Aquarius", "Blend"].map(named));
  const found = (text: string) =>
    findProjects({ ...NO_LABELS, projects }, text).map(({ name }) => name);
  expect(found("blend")).toEqual(["Blend", "Liquid Blend"]);
  expect(found("b")).toEqual([]);
  expect(findProjects(NO_LABELS, "blend")).toEqual([]);
});

test("a form is opened with what is known, and nothing slips out of it", () => {
  const fieldsOf = (form: string) => {
    const { origin, pathname, searchParams } = new URL(form);
    expect(origin + pathname).toBe(
      "https://github.com/soroscan-io/directory/issues/new",
    );
    return Object.fromEntries(searchParams);
  };
  expect(fieldsOf(listForm("project"))).toEqual({ template: "project.yml" });
  expect(
    fieldsOf(
      listForm("report", { subject: "GAUARS...ZSPNJU", address: OTHER }),
    ),
  ).toEqual({
    template: "report.yml",
    title: "report: GAUARS...ZSPNJU",
    address: OTHER,
  });
  expect(
    fieldsOf(listForm("correction", { subject: "Swap & Go&labels=done" })),
  ).toEqual({
    template: "correction.yml",
    title: "correction: Swap & Go&labels=done",
    address: "Swap & Go&labels=done",
  });
});
