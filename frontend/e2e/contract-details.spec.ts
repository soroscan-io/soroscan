import { expect, test, type Page } from "@playwright/test";
import { Asset, Networks } from "@stellar/stellar-sdk/base";
import {
  build,
  commit,
  hash,
  ownBuild,
  release,
  repository,
} from "../src/lib/github/build-records.fixture";
import {
  accountAddress,
  assetBalance,
  balance,
  builtIn,
  code,
  contractAddress,
  i128,
  instance,
  kept,
  lentBy,
  ownCode,
  pair,
  string,
  symbol,
  tagged,
} from "../src/lib/ledger-entry.fixture";
import { imports, notes, wasmWith } from "../src/lib/wasm.fixture";
import * as xdr from "@stellar/stellar-sdk/xdr";
import {
  accountOf,
  blockLiveHosts,
  contractOf,
  countCalls,
  countsOf,
  GITHUB,
  HORIZON_PROVIDERS,
  INDEXER,
  keepInLedger,
  LABELS,
  labelWith,
  RPC_PROVIDERS,
  sideways,
  tellLife,
  wait,
  type PastEvent,
} from "./hermetic";

const [CONTRACT, LENDER, KEEPER, SHARE] = [7, 8, 9, 10].map(contractOf);
const [ADMIN, ISSUER] = [11, 12].map(accountOf);
const XLM_CONTRACT = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const PAGE = `/contract/${CONTRACT}`;

const { scvAddress, scvU32 } = xdr.ScVal;
const HASH = Uint8Array.from(Buffer.from(hash, "hex"));

// what lets a contract put other code in its own place
const REPLACES = imports("l.6", "l.1");
const NAMED = { source_repo: `github:${repository}` };

const tokenContract = (assetCode: string) =>
  new Asset(assetCode, ISSUER).contractId(Networks.PUBLIC);

const LIST = {
  names: [
    {
      address: ISSUER,
      name: "Farm",
      kind: "issuer",
      source: "https://farm.example",
      project: "farm",
    },
  ],
  projects: [
    {
      id: "farm",
      name: "Farm",
      kind: "defi",
      about: "People lend vegetables here.",
      tokens: [`BEET-${ISSUER}`, `CARROT-${ISSUER}`],
    },
  ],
};

const adminIs = (address: xdr.ScAddress) =>
  pair(xdr.ScVal.scvVec([symbol("Admin")]), scvAddress(address));

/** A contract with code of its own, and what it keeps beside it. */
function withCode(
  parts: number[][],
  storage: xdr.ScMapEntry[] = [adminIs(accountAddress(ADMIN))],
): string[] {
  return [
    instance(CONTRACT, ownCode(HASH), storage),
    code(HASH, wasmWith(...parts)),
  ];
}

const HELD = [
  balance(XLM_CONTRACT, CONTRACT, assetBalance(12_345_678_901_234n)),
  balance(tokenContract("CARROT"), CONTRACT, assetBalance(5_000_000n)),
];

/** The contract that the network gives a token, with who can make more. */
const givenTo = (assetCode: string, contract: string, admin: xdr.ScAddress) =>
  instance(contract, builtIn(), [
    pair(
      symbol("METADATA"),
      xdr.ScVal.scvMap([
        pair(symbol("decimal"), scvU32(7)),
        pair(symbol("name"), string(`${assetCode}:${ISSUER}`)),
        pair(symbol("symbol"), string(assetCode)),
      ]),
    ),
    adminIs(admin),
  ]);

/** Signers of an account, and the weight that they need together. */
function signedBy(weights: number[], needed: number) {
  const thresholds = {
    low_threshold: needed,
    med_threshold: needed,
    high_threshold: needed,
  };
  return {
    id: ADMIN,
    account_id: ADMIN,
    sequence: "1",
    subentry_count: 0,
    last_modified_ledger: 1,
    balances: [{ balance: "5.0000000", asset_type: "native" }],
    signers: weights.map((weight, index) => ({
      key: accountOf(40 + index),
      weight,
      type: "ed25519_public_key",
    })),
    thresholds,
    flags: {
      auth_required: false,
      auth_revocable: false,
      auth_immutable: false,
      auth_clawback_enabled: false,
    },
  };
}

const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

/** What a transaction did that called the contract. */
const callIn = (transaction: string) => ({
  id: transaction,
  paging_token: "1",
  transaction_hash: transaction,
  type: "invoke_host_function",
  source_account: ADMIN,
  created_at: hoursAgo(2),
  transaction: { fee_charged: "189", successful: true },
  address: "",
  function: "HostFunctionTypeHostFunctionTypeInvokeContract",
  parameters: [
    scvAddress(contractAddress(CONTRACT)),
    symbol("lend"),
    scvU32(5),
  ].map((value) => ({ type: value.type, value: value.toXdr("base64") })),
});

/** Lets Horizon know the admin, and pay a tenth of a USDC for one of all. */
async function answerHorizon(page: Page, admin: () => object | number) {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname === `/accounts/${ADMIN}`) {
        const answer = admin();
        return typeof answer === "number"
          ? route.fulfill({ status: answer, json: {} })
          : route.fulfill({ json: answer });
      }
      if (pathname === "/paths/strict-send") {
        const sold = Number(searchParams.get("source_amount"));
        const record = {
          destination_amount: (sold / 10).toFixed(7),
          path: [],
        };
        return route.fulfill({ json: { _embedded: { records: [record] } } });
      }
      const [, called] = /^\/transactions\/(\w+)\/operations$/.exec(
        pathname,
      ) ?? [undefined, undefined];
      return called === undefined
        ? route.abort()
        : route.fulfill({ json: { _embedded: { records: [callIn(called)] } } });
    });
  }
}

const BY_ADMIN = { source: ADMIN, called: CONTRACT };

const LIFE: PastEvent[] = [
  {
    ...BY_ADMIN,
    what: "extended",
    ledger: 900,
    closed_at: hoursAgo(2),
    function: "lend",
    until: 2000,
  },
  {
    ...BY_ADMIN,
    what: "changed",
    ledger: 800,
    closed_at: hoursAgo(900),
    function: "upgrade",
    code: hash,
  },
  {
    what: "created",
    ledger: 700,
    closed_at: "2024-07-01T12:00:00Z",
    source: ADMIN,
    called: KEEPER,
    function: "deploy",
    code: "01".repeat(32),
    until: 1700,
  },
];

/** Lets the index have one call of the contract, or as many as given. */
async function answerIndex(page: Page, { calls = 1 } = {}) {
  await page.route(INDEXER, (route) =>
    route.request().url().includes(`/contracts/${CONTRACT}/transactions`)
      ? route.fulfill({
          json: {
            transactions: Array.from({ length: calls }, (_, index) => ({
              tx_hash: String(index).padStart(64, "a"),
              ledger: 900,
              closed_at: hoursAgo(2 + index),
              function: "lend",
              args: [],
              fee_charged: "189",
            })),
          },
        })
      : route.abort(),
  );
  await tellLife(page, CONTRACT, LIFE);
  await countCalls(page, (contracts) =>
    countsOf(contracts, [
      {
        contract: CONTRACT,
        name: "lend",
        calls: 9000,
        before: 6000,
        firstCalledAt: "2024-07-01T12:00:00Z",
      },
    ]),
  );
}

const panel = (page: Page, title: string) =>
  page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name: title }),
  });
/** One fact of a panel, by its label. */
const fact = (page: Page, title: string, label: string) =>
  panel(page, title).getByRole("term").filter({ hasText: label }).locator("..");
const behind = (page: Page, label: string) =>
  fact(page, "Who is behind it", label);
const about = (page: Page, label: string) =>
  fact(page, "About this contract", label);
const holdings = (page: Page) =>
  panel(page, "What it holds").getByRole("listitem");
/** One of the numbers above all panels. */
const stat = (page: Page, label: string) =>
  page
    .locator("main dl")
    .first()
    .getByRole("term")
    .filter({ hasText: label })
    .locator("..");

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  await labelWith(page, LIST);
  await answerIndex(page);
  await answerHorizon(page, () => signedBy([1, 1, 1], 2));
});

test("a contract shows if it can change, who is behind it, and what it holds", async ({
  page,
}) => {
  const asked: string[] = [];
  await page.route(GITHUB, (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { attestations: [release, build] } });
  });
  const parts = [REPLACES, notes({ ...NAMED, title: "Farm vault" })];
  await keepInLedger(page, [...withCode(parts), ...HELD]);
  await page.goto(PAGE);

  await expect(stat(page, "Code can change")).toContainText(
    "Yesits own code decides who may",
  );
  await expect(stat(page, "Source code")).toContainText(
    "Provenbuilt by GitHub",
  );
  await expect(stat(page, "Calls in 7 days")).toContainText("63,000");
  await expect(stat(page, "In use since")).toContainText(
    "Jul 2024last called 2h ago",
  );
  expect(asked).toEqual([`/repos/${repository}/attestations/sha256:${hash}`]);

  await expect(
    behind(page, "Admin").locator(`[data-address="${ADMIN}"]`),
  ).toBeVisible();
  await expect(behind(page, "Admin")).toContainText(
    "any 2 of its 3 signers have to sign",
  );
  const source = behind(page, "Source code");
  await expect(source).toContainText(
    `GitHub built exactly this code from it, at commit ${commit.slice(0, 7)}`,
  );
  await expect(source.getByRole("link", { name: repository })).toHaveAttribute(
    "href",
    `https://github.com/${repository}/tree/${commit}`,
  );
  await expect(behind(page, "Its author says")).toContainText("Farm vault");
  await expect(panel(page, "Who is behind it").getByRole("term")).toHaveText([
    "Made by",
    "Admin",
    "Code changed",
    "Source code",
    "Its author says",
  ]);

  await expect(holdings(page)).toHaveCount(2);
  await expect(holdings(page).first()).toContainText(
    /XLM1,234,567\.8901234Stellar's own coinabout 123,456 USDC/,
  );
  await expect(holdings(page).last()).toContainText(
    /CARROT0\.5issued by.*Farm.*about 0\.05 USDC/,
  );
  await panel(page, "What it holds")
    .getByRole("button", { name: "What is this?" })
    .hover();
  // XLM and two of the project
  await expect(page.getByRole("tooltip")).toContainText("3 in all");
});

test("a build by steps of its author is only half a proof", async ({
  page,
}) => {
  await page.route(GITHUB, (route) =>
    route.fulfill({ json: { attestations: [release, ownBuild.record] } }),
  );
  const ownHash = Uint8Array.from(Buffer.from(ownBuild.hash, "hex"));
  const named = notes({ source_repo: `github:${ownBuild.repository}` });
  await keepInLedger(page, [
    instance(CONTRACT, ownCode(ownHash)),
    code(ownHash, wasmWith(named)),
  ]);
  await page.goto(PAGE);

  await expect(stat(page, "Source code")).toContainText(
    "Partly provenits author wrote the build steps",
  );
  const source = behind(page, "Source code");
  await expect(source).toContainText(
    `at commit ${ownBuild.commit.slice(0, 7)}, but its author wrote`,
  );
  await expect(
    source.getByRole("link", { name: "the build steps" }),
  ).toHaveAttribute("href", ownBuild.steps);
  await expect(page.getByText(/built exactly/)).toHaveCount(0);
});

// everything but a build that GitHub vouches for, and what the page says of it
const NOT_PROVEN: {
  name: string;
  answer: { status: number; json?: object } | "nothing";
  short: string;
  whole: string;
}[] = [
  {
    name: "no record",
    answer: { status: 404, json: { message: "Not Found" } },
    short: "Claimedonly its author says so",
    whole: "Only its author says so. GitHub has no record of a build.",
  },
  {
    name: "only the record of a release",
    answer: { status: 200, json: { attestations: [release] } },
    short: "Claimedonly its author says so",
    whole: "Only its author says so. GitHub has no record of a build.",
  },
  {
    name: "a record in an unknown form",
    answer: { status: 200, json: { attestations: [{ bundle: null }] } },
    short: "-it could not be checked",
    whole: "GitHub has a record of a build that could not be checked here.",
  },
  {
    name: "a refusal, as after too many questions",
    answer: { status: 403, json: { message: "API rate limit exceeded" } },
    short: "-GitHub did not answer",
    whole: "Not checked, because GitHub refuses to answer for now.",
  },
  {
    name: "a failure",
    answer: { status: 503 },
    short: "-GitHub did not answer",
    whole: "Not checked, because GitHub did not answer.",
  },
  {
    name: "nothing at all",
    answer: "nothing",
    short: "-GitHub did not answer",
    whole: "Not checked, because GitHub did not answer.",
  },
];

for (const { name, answer, short, whole } of NOT_PROVEN) {
  test(`source code is not called proven when GitHub has ${name}`, async ({
    page,
  }) => {
    await page.route(GITHUB, (route) =>
      answer === "nothing" ? route.abort() : route.fulfill(answer),
    );
    await keepInLedger(page, withCode([notes(NAMED)]));
    await page.goto(PAGE);

    await expect(stat(page, "Source code")).toContainText(short);
    const source = behind(page, "Source code");
    await expect(source).toContainText(whole);
    // still where its author says that it is
    await expect(
      source.getByRole("link", { name: repository }),
    ).toHaveAttribute("href", `https://github.com/${repository}`);
    await expect(page.getByText(/proven|built exactly/i)).toHaveCount(0);
  });
}

test("a proof that GitHub refused can be asked for again", async ({ page }) => {
  let isRefused = true;
  await page.route(GITHUB, (route) =>
    isRefused
      ? route.fulfill({ status: 429, json: {} })
      : route.fulfill({ json: { attestations: [build] } }),
  );
  await keepInLedger(page, withCode([notes(NAMED)]));
  await page.goto(PAGE);
  const source = behind(page, "Source code");
  await expect(source).toContainText("GitHub refuses to answer for now.");
  isRefused = false;
  await source.getByRole("button", { name: "Try again now" }).click();
  await expect(source).toContainText("GitHub built exactly this code");
  await expect(stat(page, "Source code")).toContainText("Proven");
});

test("a contract warns about the reported website that its author names", async ({
  page,
}) => {
  const source = "https://github.com/soroscan-io/directory/issues/8";
  await labelWith(page, {
    domains: [
      {
        domain: "farm.example",
        note: "Asks its visitors for their recovery phrase.",
        source,
      },
    ],
  });
  const named = notes({ desc: "Lend at https://app.farm.example/join today." });
  await keepInLedger(page, withCode([named]));
  await page.goto(PAGE);

  await expect(
    page.getByText(
      "The website that its author names, farm.example, was reported: Asks its visitors for their recovery phrase.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Read the report" }),
  ).toHaveAttribute("href", source);
  await expect(behind(page, "Its author says")).toContainText("Lend at");
  await expect(page.locator('a[href*="farm.example"]')).toHaveCount(0);
});

test("a contract that names nobody still has a maker", async ({ page }) => {
  let questions = 0;
  await page.route(GITHUB, (route) => {
    questions++;
    return route.abort();
  });
  await keepInLedger(page, withCode([imports("l.1", "x.6")], []));
  await page.goto(PAGE);

  await expect(stat(page, "Code can change")).toContainText(
    "Nonot even its author can",
  );
  await expect(stat(page, "Source code")).toContainText(
    "Not namedthe code does not say where",
  );
  await expect(panel(page, "About this contract")).toBeVisible();
  await expect(panel(page, "Who is behind it").getByRole("term")).toHaveText([
    "Made by",
    "Code changed",
  ]);
  expect(questions).toBe(0);
});

test("code that is not there is not said to be unchangeable", async ({
  page,
}) => {
  const [contract] = withCode([]);
  await keepInLedger(page, [contract]);
  await page.goto(PAGE);
  for (const label of ["Code can change", "Source code"]) {
    await expect(stat(page, label)).toContainText("-its code cannot be read");
  }
});

test("code that could not be loaded leaves the rest of the page", async ({
  page,
}) => {
  const [contract] = withCode([]);
  await keepInLedger(page, [contract, ...HELD]);
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { params } = route.request().postDataJSON();
      const { type } = xdr.LedgerKey.fromXdr(params.keys[0], "base64");
      return type === "contractCode" ? route.abort() : route.fallback();
    });
  }
  await page.goto(PAGE);
  for (const label of ["Code can change", "Source code"]) {
    await expect(stat(page, label)).toContainText("-could not be loaded");
  }
  await expect(about(page, "Code size")).toContainText(
    "Could not load its code",
  );
  await expect(behind(page, "Admin")).toContainText("any 2 of its 3 signers");
  await expect(holdings(page)).toHaveCount(2);
});

test("the contract of a token belongs to the network", async ({ page }) => {
  const token = tokenContract("CARROT");
  await keepInLedger(page, [givenTo("CARROT", token, contractAddress(KEEPER))]);
  await page.goto(`/contract/${token}`);

  await expect(stat(page, "Code can change")).toContainText(
    "Noonly with the network",
  );
  await expect(stat(page, "Source code")).toContainText(
    "Publicpart of the network",
  );
  await expect(
    behind(page, "Token").getByRole("link", { name: "CARROT" }),
  ).toHaveAttribute("href", `/asset/CARROT-${ISSUER}`);
  // somebody else can make more of it than its issuer
  const admin = behind(page, "Admin");
  await expect(admin).toContainText("a contract, so its own rules decide");
  await admin.getByRole("button", { name: "What is this?" }).hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "can make more of this token",
  );
});

test("code that another contract keeps can change without this one", async ({
  page,
}) => {
  await keepInLedger(page, [
    instance(CONTRACT, lentBy(contractAddress(LENDER), "v1")),
    kept(LENDER, tagged("v1"), xdr.ScVal.scvBytes(HASH)),
    code(HASH, wasmWith(imports("l.1"))),
  ]);
  await page.goto(PAGE);
  await expect(stat(page, "Code can change")).toContainText(
    "Yesanother contract decides",
  );
  await expect(
    about(page, "Runs").locator(`[data-address="${LENDER}"]`),
  ).toBeVisible();
});

test("an admin is shown with who can sign for it", async ({ page }) => {
  let answer: object | number = 404;
  await answerHorizon(page, () => answer);
  await keepInLedger(page, withCode([REPLACES]));
  await page.goto(PAGE);
  const admin = behind(page, "Admin");
  await expect(admin).toContainText("this account does not exist now");

  answer = 503;
  await page.reload();
  await expect(admin).toContainText("Could not load who signs.");
  answer = signedBy([1], 0);
  await admin.getByRole("button", { name: "Try again now" }).click();
  await expect(admin).toContainText("one key is enough to sign for it");

  answer = signedBy([0], 0);
  await page.reload();
  await expect(admin).toContainText("nobody can sign for it any more");
});

test("a list of what is held says how much of each, and whose it is", async ({
  page,
}) => {
  const vegetables = Array.from(
    { length: 11 },
    (_, index) => `VEG${String.fromCharCode(65 + index)}`,
  );
  await labelWith(page, {
    ...LIST,
    projects: [
      {
        ...LIST.projects[0],
        tokens: vegetables.map((name) => `${name}-${ISSUER}`),
      },
    ],
  });
  await keepInLedger(page, [
    ...withCode(
      [REPLACES],
      [
        adminIs(accountAddress(ADMIN)),
        pair(symbol("Share"), scvAddress(contractAddress(SHARE))),
      ],
    ),
    ...vegetables.map((name, index) =>
      balance(
        tokenContract(name),
        CONTRACT,
        // the issuer froze the first one
        assetBalance(10_000_000n * BigInt(index + 1), index > 0),
      ),
    ),
    // a token with code of its own, which nobody but the contract names
    balance(SHARE, CONTRACT, i128(2n ** 100n)),
    instance(SHARE, ownCode(), [
      pair(symbol("Symbol"), string("SHARE\u0007")),
      pair(symbol("Decimals"), scvU32(18)),
    ]),
  ]);
  await page.goto(PAGE);

  await expect(holdings(page)).toHaveCount(10);
  await expect(holdings(page).first()).toContainText(
    /VEGA1issued by.*frozen by its issuer/,
  );
  await expect(holdings(page).nth(1)).toContainText("about 0.2 USDC");
  await page.getByRole("button", { name: "Show 2 more" }).click();
  await expect(holdings(page)).toHaveCount(12);
  const share = holdings(page).last();
  // which it can say of itself whatever it is
  await expect(share).toContainText(
    "calls itself SHARE\ufffd1,267,650,600,228.2294014",
  );
  await expect(share.locator(`[data-address="${SHARE}"]`)).toBeVisible();
  // nobody knows a price for that one
  await expect(share).not.toContainText("USDC");
});

test("an amount without decimals is not taken for a number of tokens", async ({
  page,
}) => {
  await keepInLedger(page, [
    ...withCode(
      [REPLACES],
      [pair(symbol("Share"), scvAddress(contractAddress(SHARE)))],
    ),
    balance(SHARE, CONTRACT, i128(1_234_567n)),
  ]);
  await page.goto(PAGE);
  await expect(holdings(page)).toHaveText(
    /^Token without a name1,234,567kept by .*in its smallest units, because it does not say how many make one$/,
  );
});

test("nothing found is not said to be nothing at all", async ({ page }) => {
  await keepInLedger(page, withCode([REPLACES]));
  await page.goto(PAGE);
  await expect(panel(page, "What it holds")).toContainText(
    "It holds none of the 3 tokens that were looked for. It can hold others.",
  );
});

test("what a contract holds says when it is not all or not known", async ({
  page,
}) => {
  await keepInLedger(page, [...withCode([REPLACES]), ...HELD]);
  let isBroken = false;
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { params } = route.request().postDataJSON();
      const key = xdr.LedgerKey.fromXdr(params.keys[0], "base64");
      const isBalance =
        key.type === "contractData" && key.contractData.key.type === "scvVec";
      return isBroken && isBalance ? route.abort() : route.fallback();
    });
  }
  await page.route(LABELS, (route) => route.abort());
  await page.goto(PAGE);
  const held = panel(page, "What it holds");
  // the carrots are of a project, so without the list nobody looks for them
  await expect(holdings(page)).toHaveCount(1);
  await expect(held).toContainText(
    "The list of known tokens could not be loaded, so some may be missing here.",
  );

  isBroken = true;
  await page.reload();
  await expect(held).toContainText("Could not load what it holds");
  // the rest does not wait for it
  await expect(panel(page, "What people call")).toContainText("lend");
  await expect(about(page, "Runs")).toBeVisible();
  isBroken = false;
  await held.getByRole("button", { name: "Try again now" }).click();
  await expect(holdings(page)).toHaveCount(1);
});

test("a price that fails to load is not taken for no price", async ({
  page,
}) => {
  await keepInLedger(page, [...withCode([REPLACES]), ...HELD]);
  let answer: { status?: number; json: object } = { status: 503, json: {} };
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/paths/strict-send")
        ? route.fulfill(answer)
        : route.fallback(),
    );
  }
  await page.goto(PAGE);
  await expect(holdings(page).first()).toContainText("price not loaded");
  answer = { json: { _embedded: { records: [] } } };
  await page.reload();
  await expect(holdings(page).first()).toContainText("no buyer");
});

test("without our index the page still says what it can", async ({ page }) => {
  await keepInLedger(page, [...withCode([REPLACES]), ...HELD]);
  await page.route(INDEXER, (route) => route.abort());
  await page.goto(PAGE);
  await expect(stat(page, "Calls in 7 days")).toContainText(
    "-could not be loaded",
  );
  await expect(stat(page, "In use since")).toHaveText(/^In use since.*-$/);
  await expect(stat(page, "Code can change")).toContainText("Yes");
  await expect(holdings(page)).toHaveCount(2);
  await expect(panel(page, "What people call")).toContainText(
    "Could not load the calls of this contract",
  );
});

test("a contract that nobody ever called says so", async ({ page }) => {
  await answerIndex(page, { calls: 0 });
  await countCalls(page, (contracts) => countsOf(contracts, []));
  await keepInLedger(page, withCode([REPLACES]));
  await page.goto(PAGE);
  await expect(stat(page, "In use since")).toContainText(
    "-never called directly",
  );
  await expect(stat(page, "Calls in 7 days")).toContainText(
    "Nonedirectly, other contracts may still use it",
  );
});

test("a contract is not said to be unused on its first day", async ({
  page,
}) => {
  await keepInLedger(page, withCode([REPLACES]));
  const newcomer = {
    contract: CONTRACT,
    name: "lend",
    calls: 0,
    before: 0,
    firstCalledAt: hoursAgo(2),
  };
  // the list below can also know the first call before it is counted
  for (const known of [[newcomer], []]) {
    await countCalls(page, (contracts) => countsOf(contracts, known));
    await page.goto(PAGE);
    await expect(stat(page, "Calls in 7 days")).toContainText(
      "-its first day is not over yet",
    );
    await expect(stat(page, "In use since")).toHaveText(
      /[A-Z][a-z]{2} \d{4}last called 2h ago$/,
    );
  }
});

test("a contract nobody pays for is archived, and says what that means", async ({
  page,
}) => {
  await keepInLedger(page, withCode([REPLACES]), {
    latestLedger: 1000,
    liveUntilLedgerSeq: 999,
  });
  await page.goto(PAGE);
  await expect(page.getByText("so it is archived. It is not")).toBeVisible();
  await expect(about(page, "State")).toContainText("Archived");

  await keepInLedger(page, withCode([REPLACES]), {
    latestLedger: 1000,
    liveUntilLedgerSeq: 1000,
  });
  await page.reload();
  await expect(about(page, "Stays active for")).toContainText(
    "until ledger 1,000",
  );
  await expect(page.getByText("archived")).toHaveCount(0);
});

for (const network of ["testnet", "futurenet"]) {
  test(`${network} shows what the ledger itself knows`, async ({ page }) => {
    const native = new Asset("CARROT", ISSUER).contractId(
      network === "testnet" ? Networks.TESTNET : Networks.FUTURENET,
    );
    await page.route(`https://horizon-${network}.stellar.org/**`, (route) =>
      route.request().url().endsWith(`/accounts/${ADMIN}`)
        ? route.fulfill({ json: signedBy([1, 1], 2) })
        : route.abort(),
    );
    await page.route(GITHUB, (route) =>
      route.fulfill({ status: 404, json: {} }),
    );
    await keepInLedger(
      page,
      [
        ...withCode(
          [REPLACES, notes(NAMED)],
          [
            adminIs(accountAddress(ADMIN)),
            pair(symbol("Token"), scvAddress(contractAddress(native))),
          ],
        ),
        balance(native, CONTRACT, assetBalance(70_000_000n)),
        givenTo("CARROT", native, accountAddress(ISSUER)),
      ],
      {
        providers: [
          "https://soroban-testnet.stellar.org/**",
          "https://rpc-futurenet.stellar.org/**",
        ],
      },
    );
    await page.goto(`${PAGE}?network=${network}`);

    await expect(stat(page, "Code can change")).toContainText("Yes");
    await expect(stat(page, "Source code")).toContainText("Claimed");
    await expect(page.locator("main dl").first().getByRole("term")).toHaveCount(
      2,
    );
    await expect(behind(page, "Admin")).toContainText(
      "both of its signers have to sign",
    );
    // a token there is worth nothing, so nothing is said about that
    await expect(holdings(page)).toHaveText(/^CARROT7issued by [^ ]*$/);
    // nobody counts the calls, so what it can do takes their place
    await expect(panel(page, "What people call")).toHaveCount(0);
    await expect(
      page.getByText("The code of this contract does not say which functions"),
    ).toBeVisible();
  });
}

/** Looks at every label of the page in each frame, and names those that move. */
async function watchLabels(page: Page): Promise<() => Promise<string[]>> {
  const spots = await page.evaluateHandle(() => {
    const seen: Record<string, string[]> = {};
    const look = () => {
      const count: Record<string, number> = {};
      for (const label of document.querySelectorAll(
        "main :is(h1, h2, dt, th)",
      )) {
        const { left, top, height } = label.getBoundingClientRect();
        if (height > 0) {
          const text = label.textContent ?? "";
          count[text] = (count[text] ?? 0) + 1;
          // a column is as wide as what comes to stand in it
          const isColumn = label.localName === "th";
          const spot = (isColumn ? [top] : [left, top]).map(Math.round).join();
          const known = (seen[`${text} (${count[text]})`] ??= []);
          if (known.at(-1) !== spot) {
            known.push(spot);
          }
        }
      }
      requestAnimationFrame(look);
    };
    look();
    return seen;
  });
  return () =>
    spots.evaluate((seen) =>
      Object.entries(seen)
        .filter(([, places]) => places.length > 1)
        .map(([label, places]) => `${label}: ${places.join(" -> ")}`),
    );
}

const ANSWERS = [
  "code",
  "life",
  "account",
  "balances",
  "calls",
  "counts",
  "proof",
];
const FAILING: Record<string, string[]> = {
  "when all goes well": [],
  "when others fail": ["life", "account", "calls", "counts", "proof"],
  "when the ledger fails": ["code", "balances"],
};

for (const width of [320, 390, 820, 1280]) {
  for (const [name, failing] of Object.entries(FAILING)) {
    for (const order of [ANSWERS, ANSWERS.toReversed()]) {
      test(`nothing moves at ${width}px ${name}, with the ${order[0]} first`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        const doors = new Map(order.map((answer) => [answer, wait()]));
        const isGood = async (answer: string) => {
          await doors.get(answer)?.[0];
          return !failing.includes(answer);
        };
        await page.route(GITHUB, async (route) =>
          (await isGood("proof"))
            ? route.fulfill({ json: { attestations: [build] } })
            : route.abort(),
        );
        for (const pattern of HORIZON_PROVIDERS) {
          await page.route(pattern, async (route) => {
            const isAccount = route.request().url().includes("/accounts/");
            return (await isGood(isAccount ? "account" : "calls"))
              ? route.fallback()
              : route.abort();
          });
        }
        await page.route(INDEXER, async (route) => {
          const { pathname } = new URL(route.request().url());
          const asked = pathname.slice(pathname.lastIndexOf("/") + 1);
          const answer = ["counts", "life"].includes(asked) ? asked : "calls";
          return (await isGood(answer)) ? route.fallback() : route.abort();
        });
        const text = {
          ...NAMED,
          title: "Farm vault",
          desc: "Grows. ".repeat(9),
        };
        await keepInLedger(page, [
          ...withCode([REPLACES, notes(text)]),
          ...HELD,
        ]);
        for (const pattern of RPC_PROVIDERS) {
          await page.route(pattern, async (route) => {
            const { params } = route.request().postDataJSON();
            const key = xdr.LedgerKey.fromXdr(params.keys[0], "base64");
            const answer =
              key.type === "contractCode"
                ? "code"
                : params.keys.length > 1
                  ? "balances"
                  : "contract";
            return (await isGood(answer)) ? route.fallback() : route.abort();
          });
        }
        await page.goto(PAGE);
        await expect(stat(page, "Code can change")).toBeVisible();
        // words get another width with it
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const moved = await watchLabels(page);
        for (const answer of order) {
          doors.get(answer)?.[1]();
          await page.waitForTimeout(100);
        }
        await expect(about(page, "Runs")).toBeVisible();
        await expect(page.locator('main [data-slot="skeleton"]')).toHaveCount(
          0,
        );
        await expect(page.getByText(/could not be loaded/).first()).toBeVisible(
          { visible: failing.length > 0 },
        );
        expect(await moved()).toEqual([]);
      });
    }
  }
}

for (const width of [320, 390, 768]) {
  test(`fits a screen of ${width}px, however much there is to say`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await labelWith(page, {
      ...LIST,
      names: [
        { ...LIST.names[0], name: "W".repeat(40) },
        {
          address: ADMIN,
          name: "The Association of People Who Keep the Keys of Contracts",
          kind: "service",
          source: "https://farm.example",
        },
      ],
      projects: [{ ...LIST.projects[0], tokens: [`WWWWWWWWWWWW-${ISSUER}`] }],
    });
    // a record that says nothing leaves the longest answer
    await page.route(GITHUB, (route) =>
      route.fulfill({ json: { attestations: [{}] } }),
    );
    const most = 2n ** 63n - 1n;
    await keepInLedger(page, [
      ...withCode(
        [
          REPLACES,
          notes({
            source_repo: `github:${"organization-".repeat(3)}a/${"W".repeat(60)}`,
            title: "W".repeat(90),
            desc: "Nobody can say all of this in one breath. ".repeat(5),
            binver: "1.".repeat(30),
          }),
        ],
        [
          adminIs(accountAddress(ADMIN)),
          pair(symbol("Share"), scvAddress(contractAddress(SHARE))),
        ],
      ),
      balance(XLM_CONTRACT, CONTRACT, assetBalance(most)),
      balance(tokenContract("WWWWWWWWWWWW"), CONTRACT, assetBalance(most)),
      balance(SHARE, CONTRACT, i128(2n ** 127n - 1n)),
      instance(SHARE, ownCode(), [
        pair(symbol("Symbol"), string("W".repeat(24))),
      ]),
    ]);
    await page.goto(PAGE);

    await expect(holdings(page)).toHaveCount(3);
    await expect(holdings(page).nth(1)).toContainText("USDC");
    await expect(behind(page, "Source code")).toContainText("GitHub has");
    await expect(about(page, "Version")).toBeVisible();
    expect(await sideways(page)).toEqual([]);
    // every amount can be read to its last digit
    for (const row of await holdings(page).all()) {
      await row.scrollIntoViewIfNeeded();
      for (const part of await row.locator("a, .font-mono").all()) {
        await expect(part).toBeInViewport({ ratio: 1 });
      }
    }
  });
}
