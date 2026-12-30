import { expect, test, type Route } from "@playwright/test";
import { Asset, Networks } from "@stellar/stellar-sdk/base";
import * as xdr from "@stellar/stellar-sdk/xdr";
import {
  build,
  hash,
  repository,
} from "../src/lib/github/build-records.fixture";
import {
  accountAddress,
  assetBalance,
  balance,
  code,
  instance,
  ownCode,
  pair,
  symbol,
} from "../src/lib/ledger-entry.fixture";
import { imports, notes, wasmWith } from "../src/lib/wasm.fixture";
import {
  activityOf,
  blockLiveHosts,
  contractOf,
  countCalls,
  countsOf,
  fulfillPrices,
  GITHUB,
  HORIZON_PROVIDERS,
  INDEXER,
  keepInLedger,
  labelWith,
  POST_QUANTUM,
  postQuantumOf,
  RPC_PROVIDERS,
  tellLife,
  type PastEvent,
} from "./hermetic";

const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const C1 = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const C2 = contractOf(9);
const HASH = "beef".repeat(16);

// the app runs on one text size; every other size on the page has to be a
// heading or the chip layer, named here on purpose so a stray text-[13px]
// or a reintroduced text-xs on body copy fails the build
const BODY_PX = 14;
const BODY_LINE_HEIGHT_PX = 21;
const ALLOWED_PX = new Set([
  BODY_PX,
  12, // chips, badges, keycaps, type tags
  18, // section heading
  20, // header wordmark, stat readouts
  30, // page heading
  48, // home hero wordmark
]);

const TX_DETAIL = {
  hash: HASH,
  paging_token: "1",
  successful: true,
  source_account: G1,
  source_account_sequence: "203069091936010245",
  created_at: "2026-08-24T10:00:00Z",
  fee_charged: "200",
  max_fee: "1000",
  memo_type: "none",
  operation_count: 1,
  ledger: 64000123,
  envelope_xdr: "AAAAAgAAAABENVELOPE=",
  result_xdr: "AAAAAAAAAMgAAAAA=",
  fee_meta_xdr: "AAAAAgAAAAM=",
  signatures: ["c2ln"],
};

const LEDGER = {
  sequence: 64000123,
  hash: "a".repeat(64),
  closed_at: "2026-08-24T10:00:00Z",
  successful_transaction_count: 12,
  failed_transaction_count: 1,
  operation_count: 30,
  protocol_version: 23,
  paging_token: "1",
};

const ACCOUNT = {
  id: G1,
  account_id: G1,
  sequence: "203069091936010245",
  subentry_count: 2,
  last_modified_ledger: 64000123,
  home_domain: "example.com",
  balances: [
    { balance: "100.0000000", asset_type: "native" },
    {
      balance: "250.0000000",
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: G1,
      limit: "1000.0000000",
    },
  ],
  signers: [{ key: G1, weight: 1, type: "ed25519_public_key" }],
  thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 },
  flags: {
    auth_required: true,
    auth_revocable: false,
    auth_immutable: false,
    auth_clawback_enabled: false,
  },
  data: { greeting: "aGVsbG8=" },
};

const PAYMENT = {
  id: "1",
  paging_token: "1",
  transaction_hash: HASH,
  transaction_successful: true,
  type: "payment",
  source_account: G1,
  from: G1,
  to: G1,
  amount: "5.0000000",
  asset_type: "native",
  created_at: "2026-08-24T10:00:00Z",
};

const TOKEN = {
  asset_type: "credit_alphanum4",
  asset_code: "ABC",
  asset_issuer: G1,
  num_accounts: 12,
  num_liquidity_pools: 0,
  accounts: { authorized: 12 },
  balances: { authorized: "1000.0000000" },
  flags: { auth_required: false, auth_revocable: false },
};

const CODE_HASH = Uint8Array.from(Buffer.from(hash, "hex"));
const CONTRACT = [
  instance(C2, ownCode(CODE_HASH), [
    pair(symbol("Admin"), xdr.ScVal.scvAddress(accountAddress(G1))),
  ]),
  code(
    CODE_HASH,
    wasmWith(
      imports("l.6"),
      notes({ source_repo: `github:${repository}`, title: "Vault" }),
    ),
  ),
  balance(
    new Asset("ABC", G1).contractId(Networks.PUBLIC),
    C2,
    assetBalance(5_000_000n),
  ),
];

const USED = [{ contract: C1, name: "transfer", calls: 600, before: 300 }];

const LIFE = (["extended", "changed", "restored", "created"] as const).map(
  (what, index): PastEvent => ({
    what,
    ledger: 900 - index,
    closed_at: "2026-08-24T10:00:00Z",
    source: G1,
    called: C1,
    function: "deploy",
    code: hash,
    until: 2000,
  }),
);

const KNOWN = {
  source: "https://github.com/soroscan-io/directory",
  project: "farm",
};
const LIST = {
  names: [
    {
      ...KNOWN,
      address: G1,
      name: "Farm vault",
      kind: "protocol",
      tags: ["treasury", "memo-required"],
    },
    {
      ...KNOWN,
      address: C1,
      name: "Farm v1",
      kind: "protocol",
      tags: ["staking", "old"],
    },
  ],
  projects: [
    {
      id: "farm",
      name: "Farm",
      kind: "game",
      about: "People grow vegetables here.",
      website: "https://farm.example",
      docs: "https://docs.farm.example",
      source_code: "https://github.com/farm-example",
      tokens: [`ABC-${G1}`],
    },
  ],
};

function horizonHandler(route: Route) {
  const url = route.request().url();
  // the account page is only worth measuring with a body to render
  if (url.includes(`/accounts/${G1}/`)) {
    return route.fulfill({ json: { _embedded: { records: [] } } });
  }
  if (url.includes(`/accounts/${G1}`)) {
    return route.fulfill({ json: ACCOUNT });
  }
  if (url.includes(`/transactions/${HASH}/`)) {
    return route.fulfill({ json: { _embedded: { records: [] } } });
  }
  if (url.includes(`/transactions/${HASH}`)) {
    return route.fulfill({ json: TX_DETAIL });
  }
  if (url.includes(`/ledgers/${LEDGER.sequence}/operations`)) {
    return route.fulfill({ json: { _embedded: { records: [PAYMENT] } } });
  }
  if (url.includes("/ledgers/")) {
    return route.fulfill({ json: LEDGER });
  }
  if (url.includes("/ledgers?")) {
    const before = {
      ...LEDGER,
      sequence: LEDGER.sequence - 1,
      closed_at: "2026-08-24T09:59:55Z",
    };
    return route.fulfill({
      json: { _embedded: { records: [LEDGER, before] } },
    });
  }
  if (url.includes("/assets?")) {
    return route.fulfill({ json: { _embedded: { records: [TOKEN] } } });
  }
  if (url.includes("/trade_aggregations")) {
    return fulfillPrices(route, { "XLM/USDC": [0.1, 0.11, 0.105] });
  }
  return route.fulfill({ json: { _embedded: { records: [] } } });
}

function rpcHandler(route: Route) {
  return route.fulfill({
    json: {
      jsonrpc: "2.0",
      id: route.request().postDataJSON().id,
      result: {
        status: "healthy",
        latestLedger: 64000200,
        latestLedgerCloseTime: "1756000000",
        oldestLedger: 63000000,
        oldestLedgerCloseTime: "1",
        ledgerRetentionWindow: 120960,
      },
    },
  });
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, horizonHandler);
  }
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, rpcHandler);
  }
  await keepInLedger(page, CONTRACT);
  await page.route(GITHUB, (route) =>
    route.fulfill({ json: { attestations: [build] } }),
  );
  await page.route(INDEXER, (route) =>
    route.request().url().includes("/contracts/activity")
      ? route.fulfill({ json: activityOf("day", USED) })
      : route.fallback(),
  );
  await page.route(POST_QUANTUM, (route) =>
    route.fulfill({
      json: postQuantumOf(
        [
          {
            by: 1,
            hash: HASH,
            name: "transfer",
            type: "ml_dsa_65",
            at: "2026-12-25T10:00:00Z",
          },
        ],
        [2],
      ),
    }),
  );
  await countCalls(page, (contracts) => countsOf(contracts, USED));
  await tellLife(page, C2, LIFE);
  await labelWith(page, LIST);
});

// the last column is on the page only once its data has arrived
const ROUTES: Array<[string, string, string]> = [
  ["home", "/", "transactions a second"],
  ["transaction", `/tx/${HASH}`, "0.00002 XLM"],
  ["account", `/account/${G1}`, "example.com"],
  ["contract", `/contract/${C2}`, "Instance storage"],
  ["its history", `/contract/${C2}?tab=history`, "Life extended"],
  ["no contract", `/contract/${C1}`, "There is no contract at this address"],
  ["contracts", "/contracts", "each at least once"],
  ["post-quantum", "/contracts/post-quantum", "1 smart account"],
  ["projects", "/projects", "4,200"],
  ["project", "/project/farm", "4,200"],
  ["unknown project", "/project/nobody", "This project is not in the list"],
  ["ledger", "/ledger/64000123", "sent"],
  ["XLM", "/asset/XLM", "Highest"],
  ["token", `/asset/ABC-${G1}`, "Nobody traded it for"],
  ["token name", "/asset/ABC", "GADQ...OZPI"],
  ["secret key", "/secret-key", "That was a secret key"],
  ["recovery phrase", "/recovery-phrase", "That was a recovery phrase"],
  ["invalid address", "/account/hello*there.org", "This is a name from"],
  ["not found", "/no-such-page", "not found"],
];

for (const [name, path, loadedText] of ROUTES) {
  test(`${name} renders text on the locked type scale`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByText(loadedText).first()).toBeVisible();

    const offenders = await page.evaluate(() => {
      const found: Array<{ size: number; line: number; text: string }> = [];
      for (const element of Array.from(document.querySelectorAll("body *"))) {
        const own = Array.from(element.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join("")
          .trim();
        if (own === "") {
          continue;
        }
        if (element.closest(".sr-only") !== null) {
          continue; // announced to screen readers, never painted
        }
        if (element.closest('[aria-hidden="true"]') !== null) {
          continue; // decoration: a glyph drawn to fit its own box
        }
        const box = (element as HTMLElement).getBoundingClientRect();
        if (box.width === 0 || box.height === 0) {
          continue;
        }
        const style = getComputedStyle(element);
        found.push({
          size: parseFloat(style.fontSize),
          line: parseFloat(style.lineHeight),
          text: own.slice(0, 40),
        });
      }
      return found;
    });

    expect(offenders.length).toBeGreaterThan(0);

    const offScale = offenders.filter((item) => !ALLOWED_PX.has(item.size));
    expect(offScale, `off-scale text: ${JSON.stringify(offScale)}`).toEqual([]);

    // body text also has to share one rhythm, so a stray leading- utility
    // cannot quietly reintroduce a second line-height
    const offRhythm = offenders.filter(
      (item) => item.size === BODY_PX && item.line !== BODY_LINE_HEIGHT_PX,
    );
    expect(
      offRhythm,
      `body text off the shared line-height: ${JSON.stringify(offRhythm)}`,
    ).toEqual([]);
  });
}

for (const [device, width, left] of [
  ["computer", 1280, 132],
  ["phone", 390, 88],
] as const) {
  test(`on a ${device} the title of every page starts at the same place`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const places: Record<string, number> = {};
    for (const [name, path, loadedText] of ROUTES) {
      if (name !== "home") {
        await page.goto(path);
        await expect(page.getByText(loadedText).first()).toBeVisible();
        const title = page.getByRole("heading", { level: 1 });
        places[name] = (await title.boundingBox())!.x;
      }
    }
    expect(places).toEqual(
      Object.fromEntries(Object.keys(places).map((name) => [name, left])),
    );
  });
}

test("the facts below a title stand on one level", async ({ page }) => {
  for (const [path, fact] of [
    [`/account/${G1}`, "Proof"],
    [`/contract/${C1}`, "Proof"],
    [`/contract/${C2}`, "Suggest one"],
    [`/asset/ABC-${G1}`, "Proof"],
    ["/project/farm", "Docs"],
  ]) {
    await page.goto(path);
    const facts = page
      .getByRole("main")
      .getByRole("link", { name: fact })
      .locator("xpath=..");
    await expect(facts).toBeVisible();
    const levels = await facts.evaluate((row) => {
      const found: number[] = [];
      const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const words = document.createRange();
        words.selectNode(texts.currentNode);
        found.push(Math.round(words.getBoundingClientRect().bottom));
      }
      return found;
    });
    expect(levels.length, path).toBeGreaterThan(1);
    expect(new Set(levels).size, `${path}: ${levels}`).toBe(1);
  }
});
