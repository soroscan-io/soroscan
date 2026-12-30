import { expect, test, type Page, type Route } from "@playwright/test";
import * as xdr from "@stellar/stellar-sdk/xdr";
import { StrKey } from "@stellar/stellar-sdk/base";
import {
  blockLiveHosts,
  countCalls,
  countsOf,
  expectNoLookup,
  HORIZON_PROVIDERS,
  INDEXER,
  labelWith,
  RPC_PROVIDERS,
  sideways,
} from "./hermetic";

const WASM_CONTRACT =
  "CBGSBKYMYO6OMGHQXXNOBRGVUDFUDVC2XLC3SXON5R2SNXILR7XCKKY3";
const SAC_CONTRACT = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const LATE_EVENT_CONTRACT =
  "CDG43TONZXG43TONZXG43TONZXG43TONZXG43TONZXG43TONZXG42EVB";
// a well-formed contract strkey (StrKey.encodeContract of 32 x 0xab) that
// simply has no ledger entry behind it, standing in for "never deployed
// or since archived" rather than "malformed address"
const MISSING_CONTRACT =
  "CCV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XMCW";
const WASM_HASH_HEX =
  "70fe44694c9fe6b0abc69a6da4858fc2aaba04fa10492a466a1d426d04ca8560";

// real ledger entries captured from mainnet.sorobanrpc.com getLedgerEntries,
// same fixtures the unit tests use: real bytes rather than hand-built XDR,
// which cannot accidentally agree with the app's own decoder
const WASM_INSTANCE_XDR =
  "AAAABgAAAAAAAAABTSCrDMO85hjwvdrgxNWgy0HUWrrFuV3N7HUm3QuP7iUAAAAUAAAAAQAAABMAAAAAcP5EaUyf5rCrxpptpIWPwqq6BPoQSSpGah1CbQTKhWAAAAABAAAAAQAAAA8AAAAERkFSTQAAABIAAAAB1/5EvQrxHWArEJHy9KH03yEtRE0DIeoyrbPMHLurCgQ=";
const WASM_INSTANCE_LIVE_UNTIL = 67212555;
const WASM_INSTANCE_LAST_MODIFIED = 56360642;
const WASM_CODE_XDR =
  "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";
const WASM_CODE_LAST_MODIFIED = 56360626;

const SAC_INSTANCE_XDR =
  "AAAABgAAAAAAAAABJbT82FmuwvpjSEOMSJs8PBDJi20hvk/TyzDLaJU++XcAAAAUAAAAAQAAABMAAAABAAAAAQAAAAIAAAAPAAAACE1FVEFEQVRBAAAAEQAAAAEAAAADAAAADwAAAAdkZWNpbWFsAAAAAAMAAAAHAAAADwAAAARuYW1lAAAADgAAAAZuYXRpdmUAAAAAAA8AAAAGc3ltYm9sAAAAAAAOAAAABm5hdGl2ZQAAAAAAEAAAAAEAAAABAAAADwAAAAlBc3NldEluZm8AAAAAAAAQAAAAAQAAAAEAAAAPAAAABk5hdGl2ZQAA";
const SAC_INSTANCE_LIVE_UNTIL = 64261245;
const SAC_INSTANCE_LAST_MODIFIED = 50463386;

function instanceKeyOf(contract: string): string {
  const idBytes = StrKey.decodeContract(contract);
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: xdr.ScAddress.scAddressTypeContract(
        new xdr.ContractId(idBytes),
      ),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXdr("base64");
}

function codeKeyOf(hashHex: string): string {
  const bytes = new Uint8Array(hashHex.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(hashHex.slice(index * 2, index * 2 + 2), 16);
  }
  return xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: bytes }),
  ).toXdr("base64");
}

const WASM_INSTANCE_KEY = instanceKeyOf(WASM_CONTRACT);
const SAC_INSTANCE_KEY = instanceKeyOf(SAC_CONTRACT);
const WASM_CODE_KEY = codeKeyOf(WASM_HASH_HEX);

// a call this contract made, discovered the only way possible: an event it
// raised itself. The account address and function name do not matter to
// the test, only that HistoryRow has enough of a real operation to render
const INVOCATION_HASH = "aabb".repeat(16);
const CALLER = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const WASM_CONTRACT_SCVAL =
  "AAAAEgAAAAFNIKsMw7zmGPC92uDE1aDLQdRausW5Xc3sdSbdC4/uJQ==";
const HARVEST_SCVAL = "AAAADwAAAAdoYXJ2ZXN0AA=="; // symbol "harvest"
const U32_SCVAL = "AAAAAwACuHE="; // u32 178289

const FAILED_CALL_HASH = "ddee".repeat(16);
const TRAPPED_RESULT_XDR = "AAAAAAAAhTT/////AAAAAQAAAAAAAAAY/////gAAAAA=";

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

/** The meta of a call that WASM_CONTRACT ended with one of its own errors. */
function contractErrorMeta(code: number): string {
  const raised = new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(WASM_CONTRACT)),
    type: xdr.ContractEventType.diagnostic,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({
        topics: [
          xdr.ScVal.scvSymbol(asciiBytes("error")),
          xdr.ScVal.scvError(xdr.ScError.sceContract(code)),
        ],
        data: xdr.ScVal.scvString(asciiBytes("failing with contract error")),
      }),
    ),
  });
  return xdr.TransactionMeta.v4(
    new xdr.TransactionMetaV4({
      ext: xdr.ExtensionPoint.v0(),
      txChangesBefore: [],
      operations: [],
      txChangesAfter: [],
      sorobanMeta: null,
      events: [],
      diagnosticEvents: [
        new xdr.DiagnosticEvent({
          inSuccessfulContractCall: false,
          event: raised,
        }),
      ],
    }),
  ).toXdr("base64");
}

const ENTRY_BY_KEY: Record<
  string,
  { xdr: string; lastModifiedLedgerSeq: number; liveUntilLedgerSeq?: number }
> = {
  [WASM_INSTANCE_KEY]: {
    xdr: WASM_INSTANCE_XDR,
    lastModifiedLedgerSeq: WASM_INSTANCE_LAST_MODIFIED,
    liveUntilLedgerSeq: WASM_INSTANCE_LIVE_UNTIL,
  },
  [WASM_CODE_KEY]: {
    xdr: WASM_CODE_XDR,
    lastModifiedLedgerSeq: WASM_CODE_LAST_MODIFIED,
  },
  [SAC_INSTANCE_KEY]: {
    xdr: SAC_INSTANCE_XDR,
    lastModifiedLedgerSeq: SAC_INSTANCE_LAST_MODIFIED,
    liveUntilLedgerSeq: SAC_INSTANCE_LIVE_UNTIL,
  },
  // it was last called long ago, but whatever was once deployed is still there
  [instanceKeyOf(LATE_EVENT_CONTRACT)]: {
    xdr: WASM_INSTANCE_XDR,
    lastModifiedLedgerSeq: WASM_INSTANCE_LAST_MODIFIED,
    liveUntilLedgerSeq: WASM_INSTANCE_LIVE_UNTIL,
  },
  // MISSING_CONTRACT deliberately has no entry: getLedgerEntries answers
  // with an empty array, a valid response, not a provider failure
};

const LATE_EVENT_HASH = "bbcc".repeat(16);

// one indexed invocation per fixture contract; the SAC has none, which is
// how the indexer reports a contract only ever reached through
// cross-contract calls
const INDEXED_BY_CONTRACT: Record<
  string,
  Array<{ hash: string; ledger: number; fn: string }>
> = {
  [WASM_CONTRACT]: [{ hash: INVOCATION_HASH, ledger: 99_000, fn: "harvest" }],
  [LATE_EVENT_CONTRACT]: [
    { hash: LATE_EVENT_HASH, ledger: 50_000, fn: "harvest" },
  ],
};

function indexerHandler(route: Route) {
  const url = new URL(route.request().url());
  const match = /^[/]contracts[/]([A-Z0-9]+)[/]transactions$/.exec(
    url.pathname,
  );
  if (match === null) {
    return route.fulfill({ status: 404, json: { error: "no such route" } });
  }
  const fn = url.searchParams.get("function");
  const rows = (INDEXED_BY_CONTRACT[match[1]] ?? []).filter(
    (row) => fn === null || row.fn === fn,
  );
  return route.fulfill({
    json: {
      transactions: rows.map((row) => ({
        tx_hash: row.hash,
        ledger: row.ledger,
        closed_at: "2026-08-24T10:00:00Z",
        function: row.fn,
        args: [CALLER, "1"],
        fee_charged: "189",
      })),
    },
  });
}

function rpcHandler(route: Route) {
  const request = JSON.parse(route.request().postData() ?? "{}") as {
    id?: number;
    method?: string;
    params?: {
      keys?: string[];
      startLedger?: number;
      pagination?: { cursor?: string };
      filters?: Array<{ contractIds?: string[] }>;
    };
  };
  if (request.method === "getHealth") {
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: request.id,
        result: {
          status: "healthy",
          latestLedger: 100_000,
          latestLedgerCloseTime: "1000000",
          oldestLedger: 1,
          oldestLedgerCloseTime: "1",
          ledgerRetentionWindow: 120_960,
        },
      },
    });
  }
  if (request.method !== "getLedgerEntries") {
    return route.fulfill({
      json: { jsonrpc: "2.0", id: request.id, result: { status: "NOT_FOUND" } },
    });
  }
  const entries = (request.params?.keys ?? [])
    .filter((key) => key in ENTRY_BY_KEY)
    .map((key) => ({ key, ...ENTRY_BY_KEY[key] }));
  return route.fulfill({
    json: {
      jsonrpc: "2.0",
      id: request.id,
      result: { entries, latestLedger: 64_000_000 },
    },
  });
}

type CallArgument = { type: string; value: string };

function horizonHandler(route: Route) {
  return answerHorizon(route, [{ type: "U32", value: U32_SCVAL }]);
}

function answerHorizon(route: Route, args: CallArgument[]) {
  const url = route.request().url();
  if (
    url.includes(`/transactions/${INVOCATION_HASH}/operations`) ||
    url.includes(`/transactions/${LATE_EVENT_HASH}/operations`)
  ) {
    const hash = url.includes(LATE_EVENT_HASH)
      ? LATE_EVENT_HASH
      : INVOCATION_HASH;
    return route.fulfill({
      json: {
        _embedded: {
          records: [
            {
              id: "invoke",
              paging_token: "1",
              transaction_hash: hash,
              type: "invoke_host_function",
              source_account: CALLER,
              created_at: "2026-08-24T10:00:00Z",
              transaction: {
                fee_charged: "189",
                successful: hash !== LATE_EVENT_HASH,
              },
              address: "",
              function: "HostFunctionTypeHostFunctionTypeInvokeContract",
              parameters: [
                { type: "Address", value: WASM_CONTRACT_SCVAL },
                { type: "Sym", value: HARVEST_SCVAL },
                ...args,
              ],
            },
          ],
        },
      },
    });
  }
  return route.abort();
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, rpcHandler);
  }
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, horizonHandler);
  }
  await page.route(INDEXER, indexerHandler);
});

const title = (page: Page) => page.getByRole("heading", { level: 1 });

/** The first call in the list, which names its function. */
const callRow = (page: Page) =>
  page.getByRole("row").filter({ hasText: /^harvest/ });

test("a wasm contract shows its executable, storage, and interface", async ({
  page,
}) => {
  await page.goto(`/contract/${WASM_CONTRACT}`);

  await expect(title(page)).toHaveText("Contract");
  await expect(page.getByText("WebAssembly")).toBeVisible();
  await expect(page.getByText("70fe4469...04ca8560")).toBeVisible();
  await expect(page.getByText("1 entry")).toBeVisible();
  await expect(page.getByText("67,212,555")).toBeVisible();
  // the code entry loads lazily behind the instance, not blocking it
  await expect(page.getByText(/^\d[\d,]* B$/)).toBeVisible();

  // what it does, in its author's words, and who used it last
  await expect(
    page.getByText("Harvest all available KALE for your farmer."),
  ).toBeVisible();
  const calls = page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name: "What people call" }),
  });
  await expect(calls.getByRole("button", { name: "harvest 1" })).toBeVisible();
  await expect(calls.getByRole("row").nth(1)).toContainText(
    /harvest.*GADQ\.\.\.OZPI.*with.*178289/,
  );

  await page.getByRole("tab", { name: "Functions" }).click();
  await expect(page.getByText("fn harvest(")).toBeVisible();
  await expect(
    page.getByText("farmer: Address, pails: Vec<u32>"),
  ).toBeVisible();
  await expect(page.getByText("-> Vec<i128>")).toBeVisible();
  // the function's own rustdoc comment, read straight out of the spec
  await expect(
    page.getByText("Harvest multiple pails available for your KALE farmer."),
  ).toBeVisible();
  await expect(page.getByText("# Arguments")).toBeVisible();
  // a function with no doc comment gets no comment block, not an empty one
  await expect(page.getByText("fn __constructor(farm: Address)")).toBeVisible();
  // the errors a call can raise, each with its own doc and value
  await expect(page.getByText("#[contracterror]")).toBeVisible();
  await expect(page.getByText("enum Error")).toBeVisible();
  await expect(page.getByText("NoPailsProvided = 1,")).toBeVisible();
  await expect(page.getByText("No pails provided in invocation")).toBeVisible();

  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(
    page.getByRole("tabpanel", { name: "Storage" }).getByText("FARM"),
  ).toBeVisible();
});

test("a call too long for its line opens to the keyboard, and cuts no mark", async ({
  page,
}) => {
  const token = xdr.ScVal.scvAddress(
    xdr.ScAddress.scAddressTypeContract(
      new xdr.ContractId(StrKey.decodeContract(SAC_CONTRACT)),
    ),
  ).toXdr("base64");
  const args = Array<CallArgument>(9).fill({ type: "Address", value: token });
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => answerHorizon(route, args));
  }
  await page.goto(`/contract/${WASM_CONTRACT}`);
  const addresses = callRow(page).locator("[data-address]");
  await expect(addresses).toHaveCount(10);

  // the mark on hover is drawn along the edge of each address
  const shown = await addresses.evaluateAll((marks) =>
    marks.map((mark) => {
      const line = mark.closest(".line-clamp-1")!.getBoundingClientRect();
      const { left, right, top, bottom } = mark.getBoundingClientRect();
      const { outlineOffset, outlineWidth } = getComputedStyle(mark);
      const reach = parseFloat(outlineOffset) + parseFloat(outlineWidth) - 0.5;
      const isWhole =
        left - reach >= line.left &&
        right + reach <= line.right &&
        top - reach >= line.top &&
        bottom + reach <= line.bottom;
      return isWhole ? "whole" : top - reach >= line.bottom ? "none" : "a part";
    }),
  );
  expect(new Set(shown)).toEqual(new Set(["whole", "none"]));

  const last = addresses.last().getByRole("link");
  await expect(last).not.toBeInViewport();
  await addresses.first().getByRole("link").focus();
  for (let step = 1; step < 10; step++) {
    await page.keyboard.press("Tab");
  }
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
});

test("a known contract shows its name", async ({ page }) => {
  await labelWith(page, {
    names: [
      {
        address: WASM_CONTRACT,
        name: "Kale tractor",
        kind: "protocol",
        source: "https://kale.example/contracts",
      },
    ],
  });
  await page.goto(`/contract/${WASM_CONTRACT}`);
  await expect(title(page)).toHaveText("Kale tractor");
  await expect(page.getByText("Protocol contract")).toBeVisible();
  await expect(page.getByText("replaced by a newer one")).toBeHidden();
});

test("a contract that was replaced says so, and leads to its project", async ({
  page,
}) => {
  await labelWith(page, {
    names: [
      {
        address: WASM_CONTRACT,
        name: "Kale tractor v1",
        kind: "protocol",
        source: "https://kale.example/contracts",
        project: "kale",
        tags: ["staking", "old"],
      },
    ],
    projects: [
      {
        id: "kale",
        name: "Kale",
        kind: "game",
        about: "People grow vegetables here.",
      },
    ],
  });
  await page.goto(`/contract/${WASM_CONTRACT}`);
  await expect(
    page.getByText("Staking contract, replaced by a newer one"),
  ).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("link", { name: "Kale", exact: true })
    .click();
  await expect(page).toHaveURL("/project/kale");
  await expect(title(page)).toHaveText("Kale");
});

test("a contract that its own project warns about says that first", async ({
  page,
}) => {
  const proof = "https://kale.example/warning";
  await labelWith(page, {
    names: [
      {
        address: WASM_CONTRACT,
        name: "Kale tractor (do not use)",
        kind: "protocol",
        source: proof,
        tags: ["old", "do-not-use"],
      },
    ],
  });
  await page.goto(`/contract/${WASM_CONTRACT}`);
  const warning = page.getByText(
    "Do not use this contract. Its own project warns about it.",
  );
  await expect(warning).toBeVisible();
  await expect(
    warning.getByRole("link", { name: "See the proof" }),
  ).toHaveAttribute("href", proof);
  await expect(page.getByText("replaced by a newer one")).toBeHidden();
  // nobody reported it, so everybody still can
  await expect(page.getByText(/reported/i)).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Report", exact: true }),
  ).toBeVisible();

  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(warning).toBeVisible();
});

test("a stellar asset contract explains itself instead of showing an empty spec", async ({
  page,
}) => {
  await page.goto(`/contract/${SAC_CONTRACT}?tab=interface`);

  await expect(page.getByText("SEP-41")).toBeVisible();

  await page.goto(`/contract/${SAC_CONTRACT}`);
  await expect(page.getByText("Stellar Asset Contract")).toBeVisible();
  // no wasm, so no code-size row and no wasm hash to show
  await expect(page.getByText("Code size")).not.toBeVisible();
});

test("a contract with no live entry says so without guessing why", async ({
  page,
}) => {
  await page.goto(`/contract/${MISSING_CONTRACT}`);

  await expect(
    page.getByRole("heading", { name: "There is no contract at this address" }),
  ).toBeVisible();
  // nothing to show, so no tabs that would all be empty
  await expect(page.getByRole("tab")).toHaveCount(0);
});

test("an entry that cannot be read is not called missing", async ({ page }) => {
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.fulfill({
        json: {
          jsonrpc: "2.0",
          id: 1,
          result: {
            entries: [{ key: "", xdr: "AAAAbad=", lastModifiedLedgerSeq: 1 }],
            latestLedger: 1,
          },
        },
      }),
    );
  }
  await page.goto(`/contract/${MISSING_CONTRACT}`);

  await expect(page.getByText("Could not load this contract")).toBeVisible();
  await expect(page.getByText("There is no contract")).toHaveCount(0);
});

test("tabs are shareable through the url", async ({ page }) => {
  await page.goto(`/contract/${WASM_CONTRACT}?tab=storage`);
  await expect(
    page.getByRole("tabpanel", { name: "Storage" }).getByText("FARM"),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Storage" })).toHaveAttribute(
    "data-state",
    "active",
  );
});

for (const width of [320, 390]) {
  test(`every tab fits a ${width}px screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/contract/${WASM_CONTRACT}`);

    await expect(page.getByRole("tab")).toHaveCount(5);
    for (const tab of await page.getByRole("tab").all()) {
      await expect(tab).toBeInViewport({ ratio: 1 });
    }
    for (const tab of await page.getByRole("tab").all()) {
      await tab.click();
      await expect(page.getByRole("tabpanel")).not.toBeEmpty();
      expect(await sideways(page)).toEqual([]);
    }
  });
}

// the narrowest screens for each of the three distances between the words
for (const width of [360, 389, 432]) {
  test(`all tabs stand in one row of a ${width}px screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/contract/${WASM_CONTRACT}`);

    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveCount(5);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const tops = await tabs.evaluateAll((all) =>
      all.map((tab) => tab.getBoundingClientRect().top),
    );
    expect(new Set(tops).size).toBe(1);
  });
}

test("an invalid address is rejected before any request goes out", async ({
  page,
}) => {
  const address = "not-a-real-address";
  await expectNoLookup(page, `/contract/${address}`, address);
  await expect(title(page)).toHaveText("Not a valid contract address");
});

test("invocations shows a transaction that called the contract directly", async ({
  page,
}) => {
  await page.goto(`/contract/${WASM_CONTRACT}?tab=invocations`);

  await expect(title(page)).toHaveText("Contract");
  const row = page.getByRole("row").nth(1);
  // the page says which contract, so the row only says what was called
  await expect(row).toContainText(/^harvest.*GADQ\.\.\.OZPI.*with.*178289/);
  await row.locator("summary").click({ position: { x: 6, y: 10 } });
  await expect(
    row.getByRole("link", { name: /Open transaction/ }),
  ).toBeVisible();
});

test("invocations explains an empty result instead of implying nothing happened", async ({
  page,
}) => {
  await page.goto(`/contract/${SAC_CONTRACT}?tab=invocations`);

  await expect(
    page.getByText("No transaction has ever called this contract directly."),
  ).toBeVisible();
  // an empty page still points at the one way activity can hide from it
  await expect(
    page.getByText("Other contracts may still use it."),
  ).toBeVisible();
});

test("invocations that cannot be loaded are not called absent", async ({
  page,
}) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => route.abort());
  }
  await page.goto(`/contract/${WASM_CONTRACT}?tab=invocations`);

  await expect(
    page.getByText("Could not load the calls of this contract"),
  ).toBeVisible();
  await expect(page.getByText("No transaction has ever")).toHaveCount(0);
});

test("invocations says how many of a page are missing", async ({ page }) => {
  await page.route(INDEXER, (route) =>
    route.fulfill({
      json: {
        transactions: [INVOCATION_HASH, "ccdd".repeat(16)].map((hash) => ({
          tx_hash: hash,
          ledger: 99_000,
          closed_at: "2026-08-24T10:00:00Z",
          function: "harvest",
          args: [],
          fee_charged: "189",
        })),
      },
    }),
  );
  await page.goto(`/contract/${WASM_CONTRACT}?tab=invocations`);

  await expect(callRow(page)).toBeVisible();
  await expect(
    page.getByText("1 of 2 transactions could not be loaded."),
  ).toBeVisible();
});

test("a contract says no more about its calls than the index knows", async ({
  page,
}) => {
  let behindSeconds = 4 * 60 * 60;
  const calls = [
    // nothing answers for the details of the newest one
    { hash: "ccdd".repeat(16), closed_at: "2026-08-24T11:00:00Z", fn: "plant" },
    { hash: INVOCATION_HASH, closed_at: "2026-08-24T10:00:00Z", fn: "harvest" },
  ];
  let isEmpty = false;
  await page.route(INDEXER, (route) =>
    route.fulfill({
      json:
        new URL(route.request().url()).pathname === "/status"
          ? {
              last_ledger: 99_500,
              last_closed_at: "2026-08-24T11:00:00Z",
              behind_seconds: behindSeconds,
            }
          : {
              transactions: (isEmpty ? [] : calls).map(
                ({ hash, fn, ...call }) => ({
                  ...call,
                  tx_hash: hash,
                  ledger: 99_000,
                  function: fn,
                  args: [],
                  fee_charged: "189",
                }),
              ),
            },
    }),
  );
  const harvest = {
    contract: WASM_CONTRACT,
    name: "harvest",
    calls: 0,
    before: 0,
    firstCalledAt: "2025-08-24T10:00:00Z",
  };
  await countCalls(page, (contracts) =>
    countsOf(contracts, isEmpty ? [] : [harvest]),
  );
  const inUseSince = page
    .getByRole("term")
    .filter({ hasText: "In use since" })
    .locator("..");
  const late = page.getByText("the newest calls are missing");

  await page.goto(`/contract/${WASM_CONTRACT}`);
  await expect(late).toBeVisible();
  // the last one that is known need not be the last one there was
  await expect(inUseSince).toHaveText(/Aug 2025$/);
  await expect(
    page.getByText("1 of 2 transactions could not be loaded."),
  ).toBeVisible();

  isEmpty = true;
  await page.reload();
  await expect(inUseSince).toContainText("-no call known so far");
  await expect(page.getByText("So far no transaction is known")).toBeVisible();

  behindSeconds = 12;
  await page.reload();
  await expect(inUseSince).toContainText("-never called directly");
  await expect(late).toBeHidden();
});

test("invocations filter narrows the list by function", async ({ page }) => {
  await page.goto(`/contract/${WASM_CONTRACT}?tab=invocations`);
  await expect(callRow(page)).toBeVisible();

  // the dropdown offers the contract's own interface; a function with no
  // matching activity yields the filtered empty state, not a broken page
  await page.getByLabel("Filters").click();
  await page.getByLabel("Filter by function").selectOption("__constructor");
  await expect(page.getByText("No calls match these filters.")).toBeVisible();

  await page.getByLabel("Filter by function").selectOption("harvest");
  await expect(callRow(page)).toBeVisible();
});

test("the calls of picked days are asked for, once the calendar is there", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-08-26T12:00:00Z"));
  const calendarCode = "**/assets/calendar-*.js";
  await page.route(calendarCode, (route) => route.abort());
  await page.goto(`/contract/${WASM_CONTRACT}?tab=invocations`);
  await expect(callRow(page)).toBeVisible();

  await page.getByLabel("Filters").click();
  await expect(page.getByText("Could not load the calendar.")).toBeVisible();
  await page.unroute(calendarCode);
  await page.getByRole("button", { name: "Try again now" }).click();

  const asked = page.waitForRequest(
    (request) =>
      request.url().includes(`/contracts/${WASM_CONTRACT}/transactions`) &&
      new URL(request.url()).searchParams.has("from"),
  );
  await page.getByRole("button", { name: /August 20/ }).click();
  const { searchParams } = new URL((await asked).url());
  expect(searchParams.get("from")).toContain("2026-08-");
  await expect(page.getByRole("button", { name: "Clear" })).toBeEnabled();
});

test("invocations reaches history far older than any rpc retention window", async ({
  page,
}) => {
  await page.goto(`/contract/${LATE_EVENT_CONTRACT}?tab=invocations`);

  // ledger 50,000 sits half the chain behind the mocked tip; only the
  // full-history index can surface it
  const row = page.getByRole("row").nth(1);
  await expect(row).toBeVisible();
  // this fixture transaction failed on-chain, and the row must say so
  // instead of letting it pass for a success
  await expect(row.getByText("failed")).toBeVisible();
  await expect(page.getByText("No transaction has ever")).toHaveCount(0);
});

test("a failed call is explained by the error its contract declares", async ({
  page,
}) => {
  const transaction = {
    hash: FAILED_CALL_HASH,
    paging_token: "1",
    successful: false,
    source_account: CALLER,
    fee_account: CALLER,
    operation_count: 1,
    created_at: "2026-08-24T10:00:00Z",
    fee_charged: "189",
    max_fee: "1000",
    ledger: 99_000,
    memo_type: "none",
    envelope_xdr: "",
    result_xdr: TRAPPED_RESULT_XDR,
    source_account_sequence: "1",
    signatures: [],
  };
  // the ledger keys a transaction was going to read are part of its envelope
  const withCode = { ...transaction, envelope_xdr: WASM_CODE_KEY };
  const withOlderCode = { ...transaction, envelope_xdr: WASM_INSTANCE_KEY };
  let answer = withCode;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().endsWith(`/transactions/${FAILED_CALL_HASH}`)
        ? route.fulfill({ json: answer })
        : horizonHandler(route),
    );
  }
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { id, method } = JSON.parse(route.request().postData() ?? "{}") as {
        id?: number;
        method?: string;
      };
      return method === "getTransaction"
        ? route.fulfill({
            json: {
              jsonrpc: "2.0",
              id,
              result: { status: "FAILED", resultMetaXdr: contractErrorMeta(2) },
            },
          })
        : rpcHandler(route);
    });
  }

  await page.goto(`/tx/${FAILED_CALL_HASH}`);
  const reason = page.getByRole("region", { name: "Why it failed" });
  await expect(reason).toContainText("its own error: No harvestable pails.");
  await expect(reason).toContainText(
    "Harvesting all pails results in 0 reward",
  );
  await expect(reason).toContainText("Error(Contract, #2)");
  await expect(reason.getByRole("link", { name: WASM_CONTRACT })).toBeVisible();

  // an upgrade since then may have given the number another meaning
  answer = withOlderCode;
  await page.reload();
  await expect(reason).toContainText("its own error, number 2.");
  await expect(reason).not.toContainText("harvestable");
});

test("invocations says up to which ledger the list is complete", async ({
  page,
}) => {
  let behindSeconds = 12;
  await page.route(INDEXER, (route) =>
    new URL(route.request().url()).pathname === "/status"
      ? route.fulfill({
          json: {
            last_ledger: 99_500,
            last_closed_at: new Date(
              Date.now() - behindSeconds * 1000,
            ).toISOString(),
            behind_seconds: behindSeconds,
          },
        })
      : indexerHandler(route),
  );
  await page.goto(`/contract/${WASM_CONTRACT}?tab=invocations`);

  const intro = page.locator("p", { hasText: "All direct calls" });
  await expect(intro).toHaveText(
    /^All direct calls up to ledger 99,500, 1\ds ago$/,
  );
  await expect(intro.getByRole("link", { name: "99,500" })).toHaveAttribute(
    "href",
    "/ledger/99500",
  );
  const late = page.getByText("the newest calls are missing");
  await expect(late).toBeHidden();

  behindSeconds = 3 * 60 * 60;
  await page.reload();
  await expect(intro).toContainText("up to ledger 99,500, 3h ago");
  await expect(late).toBeVisible();
});

test("invocations stays readable when nothing says how fresh it is", async ({
  page,
}) => {
  await page.goto(`/contract/${WASM_CONTRACT}?tab=invocations`);

  await expect(callRow(page)).toBeVisible();
  await expect(page.getByText("All direct calls")).toHaveText(
    "All direct calls",
  );
  // what is not in the list is one tap away
  await page
    .getByText("All direct calls")
    .getByRole("button", { name: "What is this?" })
    .hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "Calls that came from other contracts are not listed",
  );
});
