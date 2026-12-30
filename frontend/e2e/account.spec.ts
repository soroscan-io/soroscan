import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import {
  blockLiveHosts,
  HORIZON_PROVIDERS,
  INDEXER,
  labelWith,
  LEDGER_ARCHIVE,
  numbered,
  RPC_PROVIDERS,
  sideways,
} from "./hermetic";

const G = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const ISSUER = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
const MISSING = "GAIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCF6M";
// one ledger account plus a subaccount id; Horizon rejects this form, so
// the page has to look up the account inside it
const MUXED =
  "MADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOAAAAAAAAAAAAG4HM";
const MALFORMED = "GBDVX4VELCDSQ54KQJYTNHXAHFLBCA77ZY2USQBM4CSHTTV7DME7KALE";
// did nothing for longer than Horizon goes back
const SILENT = "GBNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFUWS2LJNFV3TR";

const CONTRACT_SCVAL =
  "AAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQ==";
const HARVEST_SCVAL = "AAAADwAAAAdoYXJ2ZXN0AA=="; // symbol "harvest"
const U32_SCVAL = "AAAAAwACuds="; // u32 178651
// TransactionMetaV3 with the diagnostic events for harvest(178651)
const RESULT_META_XDR =
  "AAAAAwAAAAAAAAAAAAAAAQAAAAMAAAACAAAABgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAEUGFpbAAAAAAAAAABAAAAAQAAAAkqN3ZPeQMnvPzkeOjhHEPM+0L39uNfeL07eE/5TOaVDQPSadoAAAAAAAAAAAAAAAEAAAAGAAAAAAAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAEUGFpbAAAAAAAAAADAAK52wAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAAtiEAAAAAAAAl/wAAAAAAAAAAAAAAAAAAAAoAAAAAAAAAAAAAAAAAeDgyAAAADgAAAAEAAAAAAAAAAAAAAAIAAAAAAAAAAwAAAA8AAAAHZm5fY2FsbAAAAAANAAAAINeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAADwAAAAdoYXJ2ZXN0AAAAABAAAAABAAAAAQAAAAMAArnbAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAADAAAADwAAAAdmbl9jYWxsAAAAAA0AAAAg15KLcsJwPM/q9+uf9O9NUEpVqLl5/JtFDqLIQrTRzmEAAAAPAAAABG1pbnQAAAAQAAAAAQAAAAEAAAADAAK52gAAAAEAAAAAAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAAAQAAAAAAAAABAAAADwAAAARtaW50AAAACgAAAAAAAAAAAAAAAACWcwgAAAABAAAAAAAAAAAAAAACAAAAAAAAAAIAAAAPAAAACWZuX3JldHVybgAAAAAAAA8AAAAEbWludAAAAAoAAAAAAAAAAAAAAAAAlnMIAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAlmbl9yZXR1cm4AAAAAAAAPAAAAB2hhcnZlc3QAAAAACgAAAAAAAAAAAAAAAAB4ODIAAAABAAAAAAAAAAAAAAACAAAAAAAAAAIAAAAPAAAADGNvcmVfbWV0cmljcwAAAA8AAAAKcmVhZF9lbnRyeQAAAAAABQAAAAAAAAAYAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAAC3dyaXRlX2VudHJ5AAAAAAUAAAAAAAAAAQAAAAEAAAAAAAAAAAAAAAIAAAAAAAAAAgAAAA8AAAAMY29yZV9tZXRyaWNzAAAADwAAABBsZWRnZXJfcmVhZF9ieXRlAAAABQAAAAAAAAB0AAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAAEWxlZGdlcl93cml0ZV9ieXRlAAAAAAAABQAAAAAAAAB0AAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAACmVtaXRfZXZlbnQAAAAAAAUAAAAAAAAACQAAAAEAAAAAAAAAAAAAAAIAAAAAAAAAAgAAAA8AAAAMY29yZV9tZXRyaWNzAAAADwAAAA9lbWl0X2V2ZW50X2J5dGUAAAAABQAAAAAAAAfIAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAACGNwdV9pbnNuAAAABQAAAAAAnMcAAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAACG1lbV9ieXRlAAAABQAAAAAAyYkRAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAAEWludm9rZV90aW1lX25zZWNzAAAAAAAABQAAAAAAFC/4";
const CONTRACT_HASH = "cafe".repeat(16);
// a call that reaches no other contract and raises no event: the summary
// row already says everything the trace would, so the tree has nothing left
const LEAF_HASH = "dada".repeat(16);
const PLANT_SCVAL = "AAAADwAAAAVwbGFudAAAAA=="; // symbol "plant"
const ZERO_I128_SCVAL = "AAAACgAAAAAAAAAAAAAAAAAAAAA="; // i128 0
// TransactionMetaV3 with only the top-level fn_call/fn_return pair
const LEAF_META_XDR =
  "AAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAQAAAAIAAAABAAAAAAAAAAAAAAACAAAAAAAAAAMAAAAPAAAAB2ZuX2NhbGwAAAAADQAAACDX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX1wAAAA8AAAAFcGxhbnQAAAAAAAAQAAAAAQAAAAIAAAASAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAACgAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAACAAAAAAAAAAIAAAAPAAAACWZuX3JldHVybgAAAAAAAA8AAAAFcGxhbnQAAAAAAAAB";
// a leaf call that still wrote to storage: nothing for the tree to draw,
// but not nothing the call did
const LEAF_STORAGE_HASH = "beda".repeat(16);
// TransactionMetaV3 with the same plant() fn_call/fn_return pair, plus a
// temporary "Pail" entry created and its ttl extended
const LEAF_STORAGE_META_XDR =
  "AAAAAwAAAAAAAAAAAAAAAQAAAAIAAAAAA9LfZgAAAAYAAAAAAAAAAdfX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fXAAAAEAAAAAEAAAADAAAADwAAAARQYWlsAAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQAAAAMAArvxAAAAAAAAABEAAAABAAAAAQAAAA8AAAAFc3Rha2UAAAAAAAAKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABA9LfZgAAAAkiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIgPS32cAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAEAAAACAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAADAAAADwAAAAdmbl9jYWxsAAAAAA0AAAAg19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19cAAAAPAAAABXBsYW50AAAAAAAAEAAAAAEAAAACAAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQAAAAoAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAlmbl9yZXR1cm4AAAAAAAAPAAAABXBsYW50AAAAAAAAAQ==";
// a call with real sub-calls AND storage changes, so the tree and the
// storage steps both render in the same row, seam between them included
const NESTED_STORAGE_HASH = "feed".repeat(16);
// the harvest()/mint() diagnostic events from RESULT_META_XDR, plus five
// removed temporary entries and five ttl entries tacked onto the changes
const NESTED_STORAGE_META_XDR =
  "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";
// a transaction whose meta has aged out of RPC retention: the only trace
// left is the one rebuilt from the envelope's authorization entries
const AGED_HASH = "face".repeat(16);
const AGED_ENVELOPE =
  "AAAAAgAAAAAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwAAAGQAAAAAAAAAAQAAAAAAAAAAAAAAAQAAAAAAAAAYAAAAAAAAAAEREREREREREREREREREREREREREREREREREREREREREQAAAAdoYXJ2ZXN0AAAAAAEAAAADAAK52wAAAAEAAAAAAAAAAAAAAAEREREREREREREREREREREREREREREREREREREREREREQAAAAdoYXJ2ZXN0AAAAAAEAAAADAAK52wAAAAEAAAAAAAAAARERERERERERERERERERERERERERERERERERERERERERAAAABG1pbnQAAAABAAAAAwACudsAAAAAAAAAAAAAAAA=";

function account() {
  return {
    id: G,
    account_id: G,
    sequence: "203069091936010245",
    subentry_count: 3,
    last_modified_ledger: 64000123,
    home_domain: "example.com",
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [
      {
        balance: "250.0000000",
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: ISSUER,
        limit: "1000.0000000",
      },
      {
        balance: "100.0000000",
        asset_type: "native",
        selling_liabilities: "10.0000000",
      },
    ],
    signers: [
      { key: G, weight: 1, type: "ed25519_public_key" },
      { key: ISSUER, weight: 2, type: "ed25519_public_key" },
    ],
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 },
    flags: {
      auth_required: true,
      auth_revocable: false,
      auth_immutable: false,
      auth_clawback_enabled: false,
    },
    data: { greeting: "aGVsbG8=" },
  };
}

// a full page of operations: a contract call first, then three that share
// one classic transaction, so both row shapes and the grouping are covered
function operations(cursor?: string) {
  const base = cursor === undefined ? 0 : 100;
  const aged = {
    transaction_hash: AGED_HASH,
    type: "invoke_host_function",
    source_account: G,
    created_at: "2026-07-31T09:27:52Z",
    transaction: { fee_charged: "62499", successful: true },
    address: "",
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      { type: "Address", value: CONTRACT_SCVAL },
      { type: "Sym", value: HARVEST_SCVAL },
      { type: "U32", value: U32_SCVAL },
    ],
  };
  const invocation = {
    transaction_hash: CONTRACT_HASH,
    type: "invoke_host_function",
    source_account: G,
    created_at: "2026-08-24T10:00:00Z",
    transaction: { fee_charged: "100", successful: true },
    address: "",
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      { type: "Address", value: CONTRACT_SCVAL },
      { type: "Sym", value: HARVEST_SCVAL },
      { type: "U32", value: U32_SCVAL },
    ],
  };
  const payments = Array.from({ length: 18 }, (_, index) => ({
    transaction_hash:
      index < 3
        ? "beef".repeat(16)
        : (base + index).toString(16).padStart(64, "c"),
    type: "payment",
    source_account: G,
    created_at: "2026-08-24T10:00:00Z",
    transaction: { fee_charged: "200", successful: true },
    from: G,
    to: ISSUER,
    amount: `${base + index + 1}.0000000`,
    asset_type: "native",
  }));
  const records = numbered([invocation, aged, ...payments], 64_000_000 - base);
  return { _embedded: { records } };
}

// what one row opens into
function txOperations() {
  return {
    _embedded: {
      records: [
        {
          id: "1",
          paging_token: "1",
          transaction_hash: "beef".repeat(16),
          type: "create_account",
          source_account: G,
          account: ISSUER,
          to: ISSUER,
          starting_balance: "5.0000000",
          amount: "5.0000000",
        },
        {
          id: "2",
          paging_token: "2",
          transaction_hash: "beef".repeat(16),
          type: "payment",
          source_account: G,
          from: G,
          to: ISSUER,
          amount: "1.0000000",
          asset_type: "native",
        },
        {
          id: "3",
          paging_token: "3",
          transaction_hash: "beef".repeat(16),
          type: "change_trust",
          source_account: G,
          trustor: G,
          asset_code: "USDC",
          asset_issuer: ISSUER,
        },
      ],
    },
  };
}

function rpcHandler(route: Route) {
  const request = JSON.parse(route.request().postData() ?? "{}") as {
    id?: number;
    method?: string;
    params?: { hash?: string };
  };
  const metaByHash: Record<string, string> = {
    [CONTRACT_HASH]: RESULT_META_XDR,
    [LEAF_HASH]: LEAF_META_XDR,
    [LEAF_STORAGE_HASH]: LEAF_STORAGE_META_XDR,
    [NESTED_STORAGE_HASH]: NESTED_STORAGE_META_XDR,
  };
  const metaXdr = metaByHash[request.params?.hash ?? ""];
  return route.fulfill({
    json: {
      jsonrpc: "2.0",
      id: request.id,
      result:
        metaXdr === undefined
          ? { status: "NOT_FOUND" }
          : { status: "SUCCESS", resultMetaXdr: metaXdr },
    },
  });
}

// the effects Horizon keeps for good, including a contract balance that
// moved during the aged transaction
function txEffects() {
  return {
    _embedded: {
      records: [
        {
          id: "e1",
          type: "account_debited",
          account: G,
          amount: "5.9039710",
          asset_type: "native",
        },
        {
          id: "e2",
          type: "contract_credited",
          account: G,
          contract: "CAS5PJYZQ74Z7W3YO24J6MX47WG6UFY52Z4JESCAE5I4COZFPAN664B3",
          amount: "5.9039710",
          asset_type: "native",
        },
      ],
    },
  };
}

// two standing offers, one of them larger than a JS number holds
function offers() {
  return {
    _embedded: {
      records: [
        {
          id: "426903336",
          paging_token: "426903336",
          seller: G,
          selling: {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            asset_issuer: ISSUER,
          },
          buying: { asset_type: "native" },
          amount: "912880747704.3888320",
          price: "0.1234567",
          last_modified_time: "2026-08-24T10:00:00Z",
        },
        {
          id: "426903337",
          paging_token: "426903337",
          seller: G,
          selling: { asset_type: "native" },
          buying: {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            asset_issuer: ISSUER,
          },
          amount: "100.0000000",
          price: "8.1000000",
          last_modified_time: "2026-08-24T10:00:00Z",
        },
      ],
    },
  };
}

const OPENED_LEDGER = 203069091936010245n >> 32n; // from its sequence

/** The start of the account's history: ISSUER opened it, then paid it. */
function firstOperations() {
  const id = (OPENED_LEDGER << 32n) + 4097n;
  return {
    _embedded: {
      records: [
        {
          id: String(id),
          paging_token: String(id),
          type: "create_account",
          source_account: ISSUER,
          funder: ISSUER,
          account: G,
          starting_balance: "100.0000000",
          created_at: "2022-10-04T08:00:00Z",
        },
        {
          id: String(id + 1n),
          paging_token: String(id + 1n),
          type: "payment",
          source_account: ISSUER,
          created_at: "2022-10-04T08:00:00Z",
        },
      ],
    },
  };
}

function horizonHandler(route: Route) {
  const url = route.request().url();
  if (url.includes("/offers")) {
    return route.fulfill({ json: offers() });
  }
  if (url.includes("/effects")) {
    return route.fulfill({ json: txEffects() });
  }
  if (url.includes(`/accounts/${MISSING}`)) {
    return route.fulfill({ status: 404, json: { status: 404 } });
  }
  if (url.includes(`/accounts/${SILENT}/`)) {
    return route.fulfill({ status: 404, json: { status: 404 } });
  }
  if (url.includes(`/accounts/${SILENT}`)) {
    return route.fulfill({ json: { ...account(), account_id: SILENT } });
  }
  if (url.includes(`/accounts/${MALFORMED}`)) {
    // a provider answering 200 with a body of the wrong shape
    return route.fulfill({ json: { account_id: MALFORMED } });
  }
  if (url.includes("/transactions/") && url.includes("/operations")) {
    return route.fulfill({ json: txOperations() });
  }
  if (url.includes(`/transactions/${AGED_HASH}`)) {
    return route.fulfill({
      json: {
        hash: AGED_HASH,
        paging_token: "1",
        successful: true,
        source_account: G,
        source_account_sequence: "1",
        operation_count: 1,
        created_at: "2026-07-31T09:27:52Z",
        fee_charged: "100",
        max_fee: "100",
        memo_type: "none",
        envelope_xdr: AGED_ENVELOPE,
      },
    });
  }
  if (url.includes("/transactions/")) {
    return route.fulfill({
      json: {
        hash: CONTRACT_HASH,
        paging_token: "1",
        successful: true,
        source_account: G,
        source_account_sequence: "1",
        operation_count: 1,
        created_at: "2026-08-24T10:00:00Z",
        fee_charged: "100",
        max_fee: "100",
        memo_type: "none",
      },
    });
  }
  if (url.includes("/operations") && url.includes("order=asc")) {
    return route.fulfill({ json: firstOperations() });
  }
  if (url.includes("/operations")) {
    const cursor = new URL(url).searchParams.get("cursor") ?? undefined;
    return route.fulfill({ json: operations(cursor) });
  }
  for (const id of [G, ISSUER]) {
    if (url.includes(`/accounts/${id}`)) {
      return route.fulfill({ json: { ...account(), account_id: id } });
    }
  }
  return route.abort();
}

test.beforeEach(async ({ page }) => {
  await blockLiveHosts(page);
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, horizonHandler);
  }
  for (const pattern of RPC_PROVIDERS) {
    await page.route(pattern, rpcHandler);
  }
});

const title = (page: Page) => page.getByRole("heading", { level: 1 });

const panel = (page: Page, name: string) =>
  page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name, exact: true }),
  });

/** What the account holds of a token. */
const holding = (page: Page, code: string) =>
  panel(page, "Balances")
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: code, exact: true }) });

/** One of the numbers the page leads with, by what it is called. */
function headline(page: Page, label: string) {
  return page
    .locator("dl > div")
    .filter({ has: page.getByText(label, { exact: true }) });
}

test("renders holdings, signing, and identity", async ({ page }) => {
  await page.goto(`/account/${G}`);

  await expect(title(page)).toHaveText("Account");

  // the reserve is three subentries plus the two base entries, and the
  // offer holds ten more back
  const balance = headline(page, "XLM balance");
  await expect(balance).toContainText("100 XLM");
  await expect(balance.getByRole("listitem")).toHaveText([
    "87.5 spendable",
    "2.5 reserved",
    "10 in offers",
  ]);

  await expect(page.getByText("203069091936010245")).toBeVisible();
  await expect(page.getByText("1 low")).toBeVisible();
  await expect(page.getByText("example.com")).toBeVisible();
  await expect(page.getByText("It can choose its holders")).toBeVisible();

  // XLM comes first even though the provider listed USDC before it
  const held = panel(page, "Balances").getByRole("listitem");
  await expect(held).toHaveCount(2);
  await expect(held.nth(0)).toContainText("XLM");
  await expect(held.nth(0)).toContainText("100");
  await expect(held.nth(1)).toContainText("USDC");
  await expect(held.nth(1)).toContainText("250");
  await expect(held.nth(1)).toContainText("accepts up to 1,000");

  // the other key alone weighs enough for a payment, its own does not
  const about = panel(page, "About this account");
  await expect(about).toContainText(
    "A payment needs a weight of 2 from these 2 signers",
  );
  await expect(about.getByRole("listitem")).toHaveText([
    /GADQ\.\.\.OZPI.*weight 1$/,
    /GAEQ\.\.\.SH7S.*weight 2$/,
  ]);

  // a note is bytes on the ledger, and here they are text
  await expect(panel(page, "Data entries")).toContainText("greeting");
  await expect(panel(page, "Data entries")).toContainText("hello");
});

test("the page leads with how old an account is and who opened it", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-08-24T12:00:00Z"));
  await labelWith(page, {
    reports: [
      {
        address: ISSUER,
        note: "Prints money.",
        source: "https://github.com/soroscan-io/directory/issues/7",
      },
    ],
  });
  await page.goto(`/account/${G}`);

  const opened = headline(page, "Opened");
  await expect(opened).toContainText("3y ago");
  await expect(opened).toContainText("Oct 4, 2022");
  await expect(opened).toContainText("Reported");
  await expect(opened.getByRole("link", { name: ISSUER })).toBeVisible();
  await expect(headline(page, "Last activity")).toContainText("2h ago");
  await expect(headline(page, "Tokens")).toContainText(
    "1all from reported issuers",
  );
});

test("an account can be active for others after all that it did itself", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-08-24T12:00:00Z"));
  let newest = "2026-08-24T11:30:00Z";
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      new URL(route.request().url()).pathname.endsWith("/transactions")
        ? route.fulfill({
            json: { _embedded: { records: [{ created_at: newest }] } },
          })
        : route.fallback(),
    );
  }
  const onlyForOthers = /this account only sent or paid for transactions of/;
  const latest = panel(page, "Latest activity");

  // all of its own is from 10:00
  await page.goto(`/account/${G}`);
  await expect(headline(page, "Last activity")).toContainText("30m ago");
  await expect(latest).toContainText("After these, this account only sent");

  // a ledger can close between the two questions
  newest = "2026-08-24T10:00:05Z";
  await page.reload();
  await expect(headline(page, "Last activity")).toContainText("1h ago");
  await expect(latest.locator("tbody tr")).toHaveCount(5);
  await expect(latest).not.toContainText(onlyForOthers);

  await page.goto(`/account/${SILENT}`);
  await expect(headline(page, "Last activity")).toContainText("1h ago");
  await expect(latest).toContainText(
    "In the last year or so this account only sent or paid for transactions of others.",
  );
});

test("an account older than the history is dated by the ledger archive", async ({
  page,
}) => {
  const { old } = await import("../src/lib/ledger-lake-openings.fixture");
  await page.route(LEDGER_ARCHIVE, (route) =>
    route.fulfill({
      body: Buffer.from(old.file),
      contentType: "application/octet-stream",
    }),
  );
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes(`/accounts/${old.address}/`)
        ? route.fulfill({ status: 404, json: { status: 404 } })
        : route.fulfill({
            json: {
              ...account(),
              account_id: old.address,
              sequence: String(BigInt(old.ledger) << 32n),
            },
          }),
    );
  }
  await page.goto(`/account/${old.address}`);

  await expect(headline(page, "Opened")).toContainText("Nov 3, 2015");
  await expect(
    headline(page, "Opened").getByRole("link", { name: old.by }),
  ).toBeVisible();
  await expect(headline(page, "Last activity")).toContainText(
    "none in the last year or so",
  );

  const latest = panel(page, "Latest activity");
  await expect(latest).toContainText("No activity in the last year or so.");
  await latest.getByRole("link", { name: "Full history" }).click();
  await expect(page.getByRole("tab", { name: "History" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("an opening nobody can be asked about says so", async ({ page }) => {
  // no history, and the archive is out of reach
  await page.goto(`/account/${SILENT}`);

  await expect(headline(page, "Opened")).toContainText(
    "could not be looked up right now",
  );
  await expect(headline(page, "XLM balance")).toContainText("100 XLM");
});

test("on a phone the balances are in view without scrolling sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/account/${G}`);
  for (const [code, held] of [
    ["XLM", "100"],
    ["USDC", "250"],
  ]) {
    const box = await holding(page, code)
      .getByText(held, { exact: true })
      .boundingBox();
    expect(box?.x).toBeGreaterThan(0);
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThan(390);
  }
});

test("names and warnings stand beside the addresses they belong to", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await labelWith(page, {
    names: [
      {
        address: G,
        name: "Big Exchange",
        kind: "exchange",
        source: "https://exchange.example/deposits",
      },
    ],
    reports: [
      {
        address: ISSUER,
        note: "Prints money.",
        source: "https://github.com/soroscan-io/directory/issues/7",
      },
    ],
  });
  await page.goto(`/account/${G}?tab=history`);
  const payment = page.getByRole("row").nth(3);
  await expect(payment).toContainText("Reported");
  // the page already says at its top whose account this is
  await expect(payment).not.toContainText("Big Exchange");

  await page.goto(`/account/${ISSUER}?tab=history`);
  await expect(page.getByRole("row").nth(3)).toContainText("Big Exchange");

  await page.goto(`/account/${G}`);
  await expect(holding(page, "USDC")).toContainText("Reported");
  await expect(holding(page, "XLM")).not.toContainText("Reported");
  expect(requested.filter((url) => url.includes("stellar.toml"))).toEqual([]);
});

function issueForm(template: string, address: string): string {
  const title = `${template}%3A+${address.slice(0, 6)}...${address.slice(-6)}`;
  return `https://github.com/soroscan-io/directory/issues/new?template=${template}.yml&title=${title}&address=${address}`;
}

const EXCHANGE = {
  address: G,
  name: "Big Exchange",
  kind: "exchange",
  source: "https://exchange.example/deposits",
};

test("a known account shows its name and what proves it", async ({ page }) => {
  await labelWith(page, { names: [EXCHANGE] });
  await page.goto(`/account/${G}?tab=history`);
  await expect(title(page)).toHaveText("Big Exchange");
  // the title is its name, so what it is has to be said elsewhere
  await expect(page.getByText("Exchange account")).toBeVisible();
  await expect(page.getByRole("link", { name: "Proof" })).toHaveAttribute(
    "href",
    "https://exchange.example/deposits",
  );
  await expect(page.getByText("This address was reported")).toBeHidden();
  await expect(page.getByText("need a memo")).toBeHidden();
  await expect(page.locator('main a[href^="/project"]')).toHaveCount(0);
});

test("an account leads to the project that it is part of", async ({ page }) => {
  await labelWith(page, {
    names: [{ ...EXCHANGE, project: "big-exchange" }],
    projects: [
      {
        id: "big-exchange",
        name: "Big Exchange Group",
        kind: "exchange",
        about: "People buy and sell coins here.",
      },
    ],
  });
  await page.goto(`/account/${G}`);
  await page
    .getByRole("main")
    .getByRole("link", { name: "Big Exchange Group" })
    .click();
  await expect(page).toHaveURL("/project/big-exchange");
  await expect(title(page)).toHaveText("Big Exchange Group");
});

test("an account with the name of its project leads there like every other", async ({
  page,
}) => {
  await labelWith(page, {
    names: [{ ...EXCHANGE, project: "big-exchange" }],
    projects: [
      {
        id: "big-exchange",
        name: EXCHANGE.name,
        kind: "exchange",
        about: "People buy and sell coins here.",
      },
    ],
  });
  await page.goto(`/account/${G}?tab=history`);
  await expect(title(page)).toHaveText("Big Exchange");
  await page
    .getByRole("main")
    .getByRole("link", { name: "Big Exchange", exact: true })
    .click();
  await expect(page).toHaveURL("/project/big-exchange");
});

test("whoever copies the address of an account sees that it needs a memo", async ({
  page,
}) => {
  await labelWith(page, {
    names: [{ ...EXCHANGE, tags: ["memo-required"] }],
  });
  for (const address of [G, MUXED]) {
    await page.goto(`/account/${address}`);
    const warning = page.getByText(
      "Payments to this address need a memo. Without it the money may not arrive.",
    );
    await expect(warning).toBeVisible();
    const above = await page
      .locator(`main [data-address="${address}"]`)
      .first()
      .boundingBox();
    const { y } = (await warning.boundingBox())!;
    const below = await page.getByRole("tablist").boundingBox();
    expect(y).toBeGreaterThanOrEqual(above!.y + above!.height);
    expect(y).toBeLessThan(below!.y);
  }
});

test("the mark on an address is as wide as the address", async ({ page }) => {
  await page.goto(`/account/${G}`);
  const address = page.locator(`main [data-address="${G}"]`).first();
  await address.hover();
  await expect(address).toHaveAttribute("data-match");
  const mark = await address.boundingBox();
  const last = await address.getByRole("button").boundingBox();
  expect(mark!.x + mark!.width - last!.x - last!.width).toBeLessThan(8);
});

test("a home domain is not taken for the owner", async ({ page }) => {
  await page.goto(`/account/${G}`);
  await expect(page.getByText("example.com", { exact: true })).toBeVisible();
  await expect(
    page.getByText("set by the account itself, not proof of who owns it"),
  ).toBeVisible();
});

test("everybody can name or report an account", async ({ page }) => {
  await labelWith(page, {});
  // the list knows the account, not the subaccount id
  await page.goto(`/account/${MUXED}`);
  await expect(page.getByText("Name not known")).toBeVisible();
  await expect(page.getByRole("link", { name: "Suggest one" })).toHaveAttribute(
    "href",
    issueForm("name", G),
  );
  await expect(
    page.getByRole("link", { name: "Report", exact: true }),
  ).toHaveAttribute("href", issueForm("report", G));
});

test("a reported account warns on every tab", async ({ page }) => {
  await labelWith(page, {
    reports: [
      {
        address: G,
        note: "Took rent for a room that does not exist.",
        source: "https://github.com/soroscan-io/directory/issues/7",
      },
    ],
  });
  for (const tab of ["details", "history", "flow", "offers"]) {
    await page.goto(`/account/${G}?tab=${tab}`);
    await expect(
      page.getByText("Took rent for a room that does not exist."),
    ).toBeVisible();
  }
  await expect(
    page.getByRole("link", { name: "Read the report" }),
  ).toHaveAttribute(
    "href",
    "https://github.com/soroscan-io/directory/issues/7",
  );
  await expect(
    page.getByRole("link", { name: "Report", exact: true }),
  ).toBeHidden();
});

test("an account that its own project warns about says that first", async ({
  page,
}) => {
  await labelWith(page, {
    names: [
      {
        address: G,
        name: "Farm (do not use)",
        kind: "service",
        source: "https://farm.example/warning",
        tags: ["do-not-use"],
      },
    ],
  });
  await page.goto(`/account/${G}`);
  await expect(
    page.getByText("Do not use this account. Its own project warns about it."),
  ).toBeVisible();
});

const BAD_WEBSITE = {
  domain: "example.com",
  note: "Asks its visitors for their recovery phrase.",
  source: "https://github.com/soroscan-io/directory/issues/8",
};

test("an account warns on every tab about the reported website it names", async ({
  page,
}) => {
  await labelWith(page, { domains: [BAD_WEBSITE] });
  for (const tab of ["history", "flow", "offers", "details"]) {
    await page.goto(`/account/${G}?tab=${tab}`);
    await expect(
      page.getByText(
        "The website that this account names, example.com, was reported: Asks its visitors for their recovery phrase.",
      ),
    ).toBeVisible();
  }
  await expect(
    page.getByRole("link", { name: "Read the report" }),
  ).toHaveAttribute("href", BAD_WEBSITE.source);
  await expect(panel(page, "About this account")).toContainText(
    "Reported website: example.com",
  );
  await expect(page.locator('a[href*="example.com"]')).toHaveCount(0);
  // the account itself was not reported
  await expect(page.getByText("This address was reported")).toBeHidden();
  await expect(
    page.getByRole("link", { name: "Report", exact: true }),
  ).toBeVisible();
});

test("a reported account does not warn about its website too", async ({
  page,
}) => {
  await labelWith(page, {
    reports: [
      {
        address: G,
        note: "Sells copies of a token.",
        source: BAD_WEBSITE.source,
      },
    ],
    domains: [BAD_WEBSITE],
  });
  await page.goto(`/account/${G}`);
  await expect(page.getByText("This address was reported")).toBeVisible();
  await expect(page.getByText("was reported:")).toHaveCount(1);
  await expect(panel(page, "About this account")).toContainText(
    "Reported website: example.com",
  );
});

test("a list that cannot be read is not taken for an unknown name", async ({
  page,
}) => {
  await page.goto(`/account/${G}`);
  await expect(
    page.getByRole("link", { name: "Report", exact: true }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Name not known")).toBeHidden();
});

test("a buyer who pays with a token of the account itself is none", async ({
  page,
}) => {
  await page.route(HORIZON_PROVIDERS[0], (route) =>
    new URL(route.request().url()).pathname === "/paths/strict-send"
      ? route.fulfill({
          json: {
            _embedded: {
              records: [
                {
                  destination_amount: "5.0000000",
                  path: [{ asset_issuer: G }],
                },
              ],
            },
          },
        })
      : route.fallback(),
  );
  await page.goto(`/account/${G}`);
  await expect(holding(page, "USDC")).toContainText("no buyer");
});

// the summary carries links now, so a click has to land on the chevron
// rather than in the middle of the row, where an address would take it
test("a balance that its issuer froze is not worth its price", async ({
  page,
}) => {
  const { balances, ...rest } = account();
  const [usdc, xlm] = balances;
  await page.route(HORIZON_PROVIDERS[0], (route) =>
    new URL(route.request().url()).pathname === `/accounts/${G}`
      ? route.fulfill({
          json: { ...rest, balances: [{ ...usdc, is_authorized: false }, xlm] },
        })
      : route.fallback(),
  );
  await page.goto(`/account/${G}`);
  await expect(holding(page, "USDC")).toContainText("frozen by its issuer");
  await expect(holding(page, "XLM")).not.toContainText("frozen");
});

test("a held asset upgrades its chip to the issuer's icon", async ({
  page,
}) => {
  // a real 1x1 png; the icon proxy would serve exactly such bytes
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.route(INDEXER, (route) => {
    if (route.request().url().endsWith("/icon")) {
      return route.fulfill({ body: PNG, contentType: "image/png" });
    }
    return route.fulfill({ status: 404, json: { error: "no icon" } });
  });

  await page.goto(`/account/${G}`);

  const icon = page.locator(`img[src*="/assets/USDC/${ISSUER}/icon"]`).first();
  await expect(icon).toBeVisible();
});

test("a contract call reads as the call, and opens into its trace", async ({
  page,
}) => {
  await page.goto(`/account/${G}?tab=history`);

  // closed, the row says what kind of thing it was, then the call itself:
  // caller, contract, function, args
  const call = page.getByRole("row").nth(1);
  await expect(call).toContainText("Contract call");
  await expect(call).toContainText("call");
  await expect(call).toContainText("harvest(178651");
  await expect(call).not.toContainText("mint(");

  // open, it is the same tree the transaction page draws, and this one is
  // the real execution, so it carries no reconstruction note
  await call.locator("summary").click({ position: { x: 6, y: 10 } });
  // wait for the tree before asserting what is absent from it, or the
  // absences pass simply because nothing has rendered yet
  await expect(call).toContainText("mint(178650");
  await expect(call).toContainText("9859848");
  await expect(call).not.toContainText("no record of how this ran");

  // it picks up where the closed row left off: the call itself is not
  // printed a second time, and only a screen reader is told what the tree is
  await expect(call.getByRole("list", { name: "Function calls" })).toHaveCount(
    1,
  );

  // and it lines up with the row above: the branch drops out of the middle
  // of the caller's identicon, past the column the chevron holds
  const columns = await call.evaluate((row) => {
    // the first cell is the type tag; the sentence and its tree are next
    const cell = row.querySelectorAll("td")[1]!;
    const left = cell.getBoundingClientRect().left;
    const icon = cell
      .querySelector("summary")!
      .querySelector("img, canvas, span[aria-hidden]")!
      .getBoundingClientRect();
    const step = cell.querySelector("ol > li")!;
    const stem = [...step.querySelectorAll("span")]
      .map((span) => span.getBoundingClientRect())
      .find((box) => box.width <= 1.5 && box.height > 2)!;
    const round = (value: number) => Math.round(value * 100) / 100;
    return {
      icon: round(icon.left + icon.width / 2 - left),
      stem: round(stem.left + stem.width / 2 - left),
    };
  });

  expect(columns.stem).toBe(columns.icon);
  const printed = await call.evaluate(
    (row) => (row.textContent ?? "").split("harvest(178651").length - 1,
  );
  expect(printed).toBe(1);
});

test("a trace survives the meta ageing out of RPC retention", async ({
  page,
}) => {
  await page.goto(`/account/${G}?tab=history`);

  // RPC has dropped this transaction's meta, so the only trace left is the
  // one rebuilt from the envelope, exactly as the transaction page does it
  const aged = page.getByRole("row").nth(2);
  await expect(aged).toContainText("harvest(178651");
  await aged.locator("summary").click({ position: { x: 6, y: 10 } });

  await expect(aged).toContainText("mint(178651");
  await expect(aged).not.toContainText("No call trace");
  // and it says what it is: authorization data, not the execution
  await expect(aged).toContainText("no record of how this ran");

  // what actually moved comes from the effects, which Horizon keeps for
  // good, so it is there even though the execution meta is gone
  await expect(aged).toContainText("Net change");
  await expect(aged).toContainText("-5.903971 XLM");
  await expect(aged).toContainText("+5.903971 XLM");
});

// a plant()-shaped operation, the only thing that differs between the two
// leaf-call scenarios below is which hash it points at and what that hash's
// meta holds
function leafOperation(hash: string) {
  return {
    id: "leaf",
    paging_token: "999",
    transaction_hash: hash,
    type: "invoke_host_function",
    source_account: G,
    created_at: "2026-08-24T10:00:00Z",
    transaction: { fee_charged: "189", successful: true },
    address: "",
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      { type: "Address", value: CONTRACT_SCVAL },
      { type: "Sym", value: PLANT_SCVAL },
      { type: "Address", value: CONTRACT_SCVAL },
      { type: "I128", value: ZERO_I128_SCVAL },
    ],
  };
}

async function routeSingleHistoryOperation(page: Page, record: unknown) {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const url = route.request().url();
      if (url.includes("/operations") && !url.includes("/transactions/")) {
        return route.fulfill({ json: { _embedded: { records: [record] } } });
      }
      return horizonHandler(route);
    });
  }
}

test("a call with nothing further to show says so instead of a blank gap", async ({
  page,
}) => {
  await routeSingleHistoryOperation(page, leafOperation(LEAF_HASH));

  await page.goto(`/account/${G}?tab=history`);
  const call = page.getByRole("row").nth(1);
  await expect(call).toContainText("plant(");
  await call.locator("summary").click({ position: { x: 6, y: 10 } });

  // the call itself made no further calls, raised no events, and touched
  // no storage, so there is nothing to show below it beyond saying that
  await expect(call).toContainText(
    "This call did not make any further calls, emit events, or change storage.",
  );
  await expect(call).not.toContainText("No call trace is available");
});

test("a leaf call that wrote to storage shows what it wrote, not an empty tree", async ({
  page,
}) => {
  await routeSingleHistoryOperation(page, leafOperation(LEAF_STORAGE_HASH));

  await page.goto(`/account/${G}?tab=history`);
  const call = page.getByRole("row").nth(1);
  await expect(call).toContainText("plant(");
  await call.locator("summary").click({ position: { x: 6, y: 10 } });

  // no sub-calls or events for the tree, but the storage write is real
  // information and belongs here instead of the "nothing happened" message,
  // read as a step rather than a table pasted in from another page
  await expect(call).not.toContainText(
    "This call did not make any further calls",
  );
  await expect(call).toContainText("created");
  await expect(call).toContainText("temporary");
  await expect(call).toContainText("Pail");
  await expect(call).toContainText("kept until ledger");
  await expect(call).toContainText("64,151,399");
  // no leftover grid table: a step list only, matching the classic
  // operation steps this same row draws for a non-contract transaction
  await expect(call.getByRole("list", { name: "Function calls" })).toHaveCount(
    0,
  );
});

test("storage steps sit under the tree as their own labeled, self-connected groups", async ({
  page,
}) => {
  await routeSingleHistoryOperation(page, {
    id: "nested-storage",
    paging_token: "999",
    transaction_hash: NESTED_STORAGE_HASH,
    type: "invoke_host_function",
    source_account: G,
    created_at: "2026-08-24T10:00:00Z",
    transaction: { fee_charged: "189", successful: true },
    address: "",
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      { type: "Address", value: CONTRACT_SCVAL },
      { type: "Sym", value: HARVEST_SCVAL },
      { type: "U32", value: U32_SCVAL },
    ],
  });

  await page.goto(`/account/${G}?tab=history`);
  const call = page.getByRole("row").nth(1);
  await call.locator("summary").click({ position: { x: 6, y: 10 } });

  // the real nested call tree renders...
  await expect(call).toContainText("mint(178650");
  // ...and the storage it touched renders too, seam included
  await expect(call).toContainText("State changes");
  await expect(call).toContainText("Storage lifetime");
  await expect(call).toContainText("64,159,000");

  // removed entries and ttl entries are different kinds of things that
  // just happen to come from the same trace, not siblings of one another,
  // so each label owns its own <ol> and its own elbow chain rather than
  // one combined list pretending they are all steps of the same thing;
  // net change is a third such group, grouped the same consistent way, and
  // the call tree is the first list of them all
  await expect(call).toContainText("Net change");
  await expect(call.locator("ol")).toHaveCount(4);
});

test("an opened row leads to the transaction it describes", async ({
  page,
}) => {
  await page.goto(`/account/${G}?tab=history`);
  const call = page.getByRole("row").nth(1);
  await call.locator("summary").click({ position: { x: 6, y: 10 } });
  await expect(call).toContainText("mint(178650");

  // the row shows what happened; resources and the fee split live on the
  // transaction page, and this is the way there
  const link = call.getByRole("link", { name: /Open transaction/ });
  await expect(link).toBeVisible();
  await link.click();

  await expect(page).toHaveURL(`/tx/${CONTRACT_HASH}`);
  await expect(title(page)).toHaveText("Transaction succeeded");
});

test("the next page and a pointed-at row are fetched before they are asked for", async ({
  page,
}) => {
  const asked: string[] = [];
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      asked.push(route.request().url());
      return horizonHandler(route);
    });
  }

  await page.goto(`/account/${G}?tab=history`);
  await expect(page.getByRole("row").nth(1)).toContainText("harvest(");

  // the page after this one is already on its way
  await expect
    .poll(() => asked.filter((url) => url.includes("cursor=")).length)
    .toBeGreaterThan(0);

  // pointing at a row fetches what opening it will need
  const before = asked.filter((url) =>
    url.includes(`/transactions/${CONTRACT_HASH}`),
  ).length;
  expect(before).toBe(0);

  await page.getByRole("row").nth(1).hover();
  await expect
    .poll(
      () =>
        asked.filter((url) => url.includes(`/transactions/${CONTRACT_HASH}`))
          .length,
    )
    .toBeGreaterThan(0);
});

test("a new page of history starts at its own top", async ({ page }) => {
  await page.setViewportSize({ width: 1150, height: 420 });
  await page.goto(`/account/${G}?tab=history`);
  await expect(page.getByRole("row").nth(3)).toContainText("sent 1 XLM");

  await page.evaluate(async () => {
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(200);

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByLabel("Page 2")).toBeVisible();

  // the reader lands on the first row of the new page, not wherever they
  // happened to be on the last one
  const landed = await page.evaluate(() => {
    const table = document.querySelector("thead")!.getBoundingClientRect();
    return { scrollY: window.scrollY, headerTop: table.top };
  });
  expect(landed.scrollY).toBeLessThan(scrolled);
  // the table header sits just under the pager, which sits under the navbar
  expect(landed.headerTop).toBeLessThan(200);
});

test("history says what each transaction cost", async ({ page }) => {
  await page.goto(`/account/${G}?tab=history`);

  // the fee is the transaction's, joined into the same request that
  // fetched the operations, so no row waits on a second one
  await expect(page.getByRole("columnheader", { name: "Fee" })).toBeVisible();
  await expect(page.getByRole("row").nth(1)).toContainText("0.00001 XLM");
  await expect(page.getByRole("row").nth(3)).toContainText("0.00002 XLM");

  // and when it happened, both as a glance and as a timestamp. The glance is
  // relative to now, so only its shape can be asserted here; what it counts
  // is pinned by the unit tests for formatAgo
  const age = page.getByRole("row").nth(3).getByRole("cell").last();
  await expect(age).toHaveText(/^\d+(s|m|h|d|mo|y) ago$/);
  await age.getByRole("link").hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Aug 24, 2026, 10:00:00 UTC",
  );

  // the title of the column turns all of them around, on every page
  await page.getByRole("button", { name: "Age", exact: true }).click();
  await expect(age).toHaveText("Aug 24, 2026, 10:00:00 UTC");
  await page.reload();
  await expect(age).toHaveText("Aug 24, 2026, 10:00:00 UTC");
  await page.getByRole("button", { name: "Time", exact: true }).click();
  await expect(age).toHaveText(/ago$/);
});

test("history groups a transaction's operations into one row", async ({
  page,
}) => {
  await page.goto(`/account/${G}?tab=history`);

  // three of the operations share a transaction, so they are one row that
  // says how many it carries
  const grouped = page.getByRole("row").nth(3);
  await expect(grouped).toContainText("Payment");
  await expect(grouped).toContainText("and 2 more operations");

  // opening it fetches that transaction's own operations, and every step
  // of the transaction is listed under it
  await expect(page.getByText("created account")).toBeHidden();
  await grouped.locator("summary").click({ position: { x: 6, y: 10 } });
  await expect(page.getByText("created account")).toBeVisible();
  // the first ordered list is the transaction's steps; the net changes
  // below it are their own separate list, grouped the same way
  await expect(grouped.locator("ol").first().locator("li")).toHaveCount(3);
});

test("an amount that a list leaves open is read from its transaction", async ({
  page,
}) => {
  const usdc = {
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: ISSUER,
  };
  const xlm = { asset_type: "native" };
  const [PASSED_ON, CLOSED, WAITING, LONG] = ["a1", "b2", "c3", "d4"].map(
    (part) => part.repeat(32),
  );
  const operations = [
    {
      of: 2,
      hash: PASSED_ON,
      type: "payment",
      from: G,
      amount: "100",
      ...usdc,
    },
    { of: 2, hash: PASSED_ON, type: "claim_claimable_balance", claimant: G },
    { of: 1, hash: CLOSED, type: "account_merge", account: ISSUER, into: G },
    { of: 1, hash: WAITING, type: "manage_sell_offer", amount: "5" },
    // the page ends within this one
    { of: 3, hash: LONG, type: "payment", from: G, amount: "200", ...xlm },
  ].map(({ of: size, hash, ...step }) => ({
    transaction_hash: hash,
    transaction: {
      fee_charged: "100",
      successful: true,
      operation_count: size,
    },
    source_account: G,
    to: ISSUER,
    created_at: "2026-08-24T10:00:00Z",
    ...step,
  }));
  const effects: Record<string, object[]> = {
    [PASSED_ON]: [
      { type: "account_credited", account: G, amount: "100", ...usdc },
      { type: "account_debited", account: G, amount: "100", ...usdc },
    ],
    [CLOSED]: [{ type: "account_credited", account: G, amount: "7", ...xlm }],
    [WAITING]: [],
    [LONG]: [{ type: "account_debited", account: G, amount: "600", ...xlm }],
  };
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname } = new URL(route.request().url());
      const [, list, id, part] = pathname.split("/");
      const records =
        part === "effects"
          ? effects[id]
          : list === "accounts" && part === "operations"
            ? numbered(operations, 64_000_000)
            : undefined;
      return records === undefined
        ? route.fallback()
        : route.fulfill({ json: { _embedded: { records } } });
    });
  }
  await page.goto(`/account/${G}?tab=history`);

  const row = (index: number) => page.getByRole("row").nth(index);
  const inOrOut = (index: number) => row(index).getByRole("cell").nth(2);
  await expect(inOrOut(1)).toHaveText("-"); // it kept nothing of the 100 USDC
  await expect(inOrOut(2)).toHaveText("+7 XLM");
  await expect(inOrOut(3)).toHaveText("-");
  await expect(inOrOut(4)).toHaveText("-600 XLM");
  await expect(row(4)).toContainText("and 2 more operations");
});

test("history pages forward and back by cursor", async ({ page }) => {
  await page.goto(`/account/${G}?tab=history`);

  // the two pages carry different amounts, so a row says which page it is
  const firstPayment = page.getByRole("row").nth(3);
  await expect(firstPayment).toContainText("sent 1 XLM");
  await expect(page.getByRole("button", { name: "First" })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Previous page" }),
  ).toBeDisabled();

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByLabel("Page 2")).toBeVisible();
  await expect(firstPayment).toContainText("sent 101 XLM");

  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(page.getByLabel("Page 1")).toBeVisible();
  await expect(firstPayment).toContainText("sent 1 XLM");
});

for (const width of [320, 390, 768, 1024]) {
  test(`nothing of an account hides at the side at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/account/${G}`);
    await expect(panel(page, "Latest activity")).toContainText("sent 1 XLM");
    expect(await sideways(page), "Details").toEqual([]);

    await page.getByRole("tab", { name: "History" }).click();
    const call = page.getByRole("row").filter({ hasText: "harvest(" }).first();
    await call.locator("summary").click({ position: { x: 6, y: 10 } });
    await expect(call).toContainText("mint(178650");
    expect(await sideways(page), "History").toEqual([]);

    await page.getByRole("tab", { name: "Offers" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("XLM");
    expect(await sideways(page), "Offers").toEqual([]);
  });
}

test("the ring of the keyboard stays away from a tab that is clicked", async ({
  page,
}) => {
  await page.goto(`/account/${G}`);
  const history = page.getByRole("tab", { name: "History" });
  const flow = page.getByRole("tab", { name: "Money flow" });
  const ring = (tab: Locator) =>
    tab.evaluate((element) => getComputedStyle(element).outlineStyle);

  await history.click();
  await expect(history).toBeFocused();
  expect(await ring(history)).toBe("none");

  await page.keyboard.press("ArrowRight");
  await expect(flow).toBeFocused();
  expect(await ring(flow)).toBe("solid");

  // the mouse takes over again, and so does the keyboard after it left
  await history.click();
  expect(await ring(history)).toBe("none");
  await expect(page.getByRole("row").nth(1)).toContainText("harvest(");
  await expect(page.getByText("Back to")).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(history).toBeFocused();
  expect(await ring(history)).toBe("solid");
});

for (const width of [390, 768, 900, 1100]) {
  test(`the column headers sit above the first row at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const gap = () =>
      page
        .getByRole("table")
        .first()
        .evaluate(
          (table: HTMLTableElement) =>
            table.tBodies[0].getBoundingClientRect().top -
            table.tHead!.getBoundingClientRect().bottom,
        );

    // where it is narrow each row is a block of its own, without columns
    const expectHeader = async (name: string) => {
      const header = page.getByRole("columnheader", { name });
      if (width < 800) {
        await expect(header).toBeHidden();
      } else {
        await expect(header).toBeVisible();
        expect(await gap()).toBe(0);
      }
    };

    await page.goto(`/account/${G}?tab=offers`);
    await expect(page.getByRole("row").nth(1)).toContainText("XLM");
    await expectHeader("Selling");

    await page.goto(`/account/${G}?tab=history`);
    await expect(page.getByText("sent 1 XLM").first()).toBeVisible();
    await expectHeader("Transaction");
  });
}

test("the pager and the column headers stay in view while rows scroll", async ({
  page,
}) => {
  // wide enough that the table fits: below lg the wrapper scrolls sideways
  // and owns the sticky positioning instead of the page
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto(`/account/${G}?tab=history`);
  await expect(page.getByRole("row").nth(1)).toContainText("harvest(");

  const stack = await page.evaluate(async () => {
    window.scrollTo(0, 800);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const first = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "First",
    )!;
    const pager = first.parentElement!.getBoundingClientRect();
    const header = document.querySelector("th")!.getBoundingClientRect();
    return {
      siteHeaderBottom: document
        .querySelector("header")!
        .getBoundingClientRect().bottom,
      pagerTop: pager.top,
      pagerBottom: pager.bottom,
      headerTop: header.top,
    };
  });

  // the three bands stack with no gap and no overlap
  expect(stack.pagerTop).toBe(stack.siteHeaderBottom);
  expect(stack.headerTop).toBe(stack.pagerBottom);

  // nothing shows through the bands: the table bleeds past the page
  // padding, so the points that matter are the edges of the table itself
  const leaks = await page.evaluate(() => {
    const pager = [...document.querySelectorAll("button")]
      .find((button) => button.textContent === "First")!
      .parentElement!.getBoundingClientRect();
    const header = document.querySelector("thead")!.getBoundingClientRect();
    const found: string[] = [];
    [pager, header].forEach((band, index) => {
      // the top edge matters as much as the middle: a rounded corner lets a
      // pointer through to the row behind, which then hovers and shows
      for (const y of [band.top + 1, band.top + band.height / 2]) {
        for (const x of [
          header.left + 1,
          header.left + 8,
          header.left + header.width / 2,
          header.right - 8,
          header.right - 1,
        ]) {
          if (document.elementFromPoint(x, y)?.closest("tbody") !== null) {
            found.push(
              `band ${index} reaches a row at ${Math.round(x)},${Math.round(y)}`,
            );
          }
        }
      }
    });
    return found;
  });

  expect(leaks, leaks.join("; ")).toEqual([]);

  // a band can also leak by being see-through rather than by sitting under
  // a row, which no hit test would notice
  const seeThrough = await page.evaluate(() => {
    const painted = [
      document.querySelector("header")!,
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "First",
      )!.parentElement!,
      // the header row carries the fill, not the cells inside it
      document.querySelector("thead tr")!,
    ];
    // colours arrive in whatever space the theme uses, so the alpha is read
    // from the slash form as well as from rgba()
    const alphaOf = (colour: string) => {
      const slashed = /\/\s*([\d.]+)\s*\)/.exec(colour);
      if (slashed !== null) {
        return Number(slashed[1]);
      }
      const rgba = /rgba\(([^)]+)\)/.exec(colour);
      if (rgba === null) {
        return 1;
      }
      const channels = rgba[1].split(",").map(Number);
      return channels.length === 4 ? channels[3] : 1;
    };
    return painted
      .map((element, index) => {
        const style = getComputedStyle(element);
        return alphaOf(style.backgroundColor) !== 1 ||
          style.backdropFilter !== "none"
          ? `band ${index} is see-through (${style.backgroundColor})`
          : null;
      })
      .filter((problem) => problem !== null);
  });

  expect(seeThrough, seeThrough.join("; ")).toEqual([]);
  // and the controls are still reachable without scrolling back up
  await expect(
    page.getByRole("button", { name: "Next page" }),
  ).toBeInViewport();
});

test("the open tab travels in the url, and changing it moves nobody", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1150, height: 420 });
  await page.goto(`/account/${G}?tab=history`);
  await expect(page.getByRole("tab", { name: "History" })).toHaveAttribute(
    "data-state",
    "active",
  );
  await expect(page.getByRole("row").nth(1)).toContainText("harvest(");

  await page.evaluate(() => window.scrollTo(0, 60));
  await page.getByRole("tab", { name: "Details" }).click();
  await expect(page).toHaveURL(`/account/${G}`);
  expect(await page.evaluate(() => window.scrollY)).toBe(60);

  await page.goto(`/account/${G}?tab=nonsense`);
  await expect(page.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "data-state",
    "active",
  );
});

test("a link to another tab stays on the network of the page", async ({
  page,
}) => {
  await page.route("https://horizon-testnet.stellar.org/**", horizonHandler);
  await page.goto(`/account/${G}?network=testnet`);
  await page.getByRole("link", { name: "Full history" }).click();
  await expect(page).toHaveURL(`/account/${G}?network=testnet&tab=history`);
});

test("another account's history opens at its first page", async ({ page }) => {
  const other = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      new URL(route.request().url()).pathname === `/accounts/${other}`
        ? route.fulfill({ json: account() })
        : horizonHandler(route),
    );
  }
  await page.goto(`/account/${other}?tab=history`);
  await expect(page.getByLabel("Page 1")).toBeVisible();
  const visit = (path: string) =>
    page.evaluate((target) => {
      window.history.pushState({}, "", target);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, path);
  await visit(`/account/${G}?tab=history`);
  await expect(page.locator("main")).toContainText(G);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByLabel("Page 2")).toBeVisible();

  await page.goBack();
  await expect(page.locator("main")).toContainText(other);
  await expect(page.getByLabel("Page 1")).toBeVisible();
});

test("offers show what the account has standing on the order book", async ({
  page,
}) => {
  await page.goto(`/account/${G}?tab=offers`);

  await expect(
    page.getByRole("columnheader", { name: "Selling" }),
  ).toBeVisible();
  const first = page.getByRole("row").nth(1);
  await expect(first).toContainText("USDC");
  await expect(first).toContainText("XLM");
  // an amount past what a float holds keeps every digit
  await expect(first).toContainText("912,880,747,704.388832");
  await expect(first).toContainText("0.1234567");
});

test("a muxed address is looked up as the account inside it", async ({
  page,
}) => {
  const asked: string[] = [];
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      asked.push(route.request().url());
      return horizonHandler(route);
    });
  }

  await page.goto(`/account/${MUXED}`);

  await expect(page.getByText("100 XLM")).toBeVisible();
  // the lookup used the account, never the M form Horizon would reject
  expect(asked.some((url) => url.includes(`/accounts/${G}`))).toBe(true);
  expect(asked.some((url) => url.includes("/accounts/M"))).toBe(false);

  // and the page says whose account this is and which subaccount was asked
  const about = panel(page, "About this account");
  await expect(about).toContainText("Shared account");
  await expect(about.getByRole("link", { name: G }).first()).toBeVisible();
  await expect(about.getByText("subaccount 1")).toBeVisible();
});

test("an unfunded address says so instead of failing", async ({ page }) => {
  await page.goto(`/account/${MISSING}`);

  await expect(
    page.getByRole("heading", { name: "There is no account at this address" }),
  ).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
});

test("an account that nobody knows a transaction of has no history, not a broken one", async ({
  page,
}) => {
  await page.route(INDEXER, (route) =>
    route.fulfill({
      json: {
        transactions: [],
        left_out: 0,
        first_ledger: 2,
        last_ledger: 66_239_999,
      },
    }),
  );
  await page.goto(`/account/${SILENT}?tab=history`);

  await expect(
    page.getByText("The public history has no activity of this account."),
  ).toBeVisible();
});

test("a malformed provider body degrades instead of crashing the page", async ({
  page,
}) => {
  await page.goto(`/account/${MALFORMED}`);

  await expect(title(page)).toHaveText("Account");
  await expect(
    page.getByRole("heading", { name: "Could not load this account" }),
  ).toBeVisible();
});

test("a direct URL that is not an account address is rejected", async ({
  page,
}) => {
  await page.goto("/account/not-an-address");

  await expect(
    page.getByRole("heading", { name: "Not a valid account address" }),
  ).toBeVisible();
});
