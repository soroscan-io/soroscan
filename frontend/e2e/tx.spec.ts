import { expect, test, type Page, type Route } from "@playwright/test";
import {
  blockLiveHosts,
  expectNoLookup,
  HORIZON_PROVIDERS,
  INDEXER,
  labelWith,
  LEDGER_ARCHIVE,
  RPC_PROVIDERS,
  sideways,
} from "./hermetic";

const HASH = "beef".repeat(16);
const FAILED_HASH = "dead".repeat(16);
const SOROBAN_HASH = "cafe".repeat(16);
const MALFORMED_HASH = "1234".repeat(16);
// a genuine classic payment envelope and its result, so the decoded tab
// walks a real structure; this one carries both + and / so the lab link
// has to escape base64 the way the lab expects
const ENVELOPE_XDR =
  "AAAAAgAAAAAiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIgAAAIYAAAAAAAAAIwAAAAAAAAAAAAAAAQAAAAAAAAABAAAAAPv7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7AAAAAAAAAAAAmJaiAAAAAAAAAAA=";
// a call that a smart account agreed to
const SMART_ACCOUNT_ENVELOPE_XDR =
  "AAAAAgAAAAAiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIgAAAIYAAAAAAAAAIwAAAAAAAAAAAAAAAQAAAAAAAAAYAAAAAAAAAAEl16cZh/mf23h2uJ8y/P2N6hcd1niSSEAnUcE7JXgb7wAAAAh0cmFuc2ZlcgAAAAAAAAABAAAAAQAAAAEl16cZh/mf23h2uJ8y/P2N6hcd1niSSEAnUcE7JXgb7wAAAAAAAAAFAAAACQAAAA0AAAADAAAAAAAAAAAAAAABJdenGYf5n9t4drifMvz9jeoXHdZ4kkhAJ1HBOyV4G+8AAAAIdHJhbnNmZXIAAAAAAAAAAAAAAAAAAAAA";
const RESULT_XDR = "AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAA=";
// a payment that went through, undone because the second operation, a trade,
// returned less than its sender would accept
const FAILED_RESULT_XDR =
  "AAAAAAAAAMj/////AAAAAgAAAAAAAAABAAAAAAAAAAAAAAAN////9AAAAAA=";
const G1 = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const G2 = "GAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSH7S";
const CONTRACT = "CAS5PJYZQ74Z7W3YO24J6MX47WG6UFY52Z4JESCAE5I4COZFPAN664B3";
const CONTRACT_SCVAL =
  "AAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQ==";
const TRANSFER_SCVAL = "AAAADwAAAAh0cmFuc2Zlcg==";
const HARVEST_SCVAL = "AAAADwAAAAdoYXJ2ZXN0AA=="; // symbol "harvest"
const U32_SCVAL = "AAAAAwACuds="; // u32 178651
const I128_SCVAL = "AAAACgAAAAAAAAAAAAAAAABJAAE="; // i128 4784129
const VEC_SCVAL = "AAAAEAAAAAEAAAACAAAAAwAAAAEAAAADAAAAAg=="; // vec [u32 1, u32 2]
const BYTES_SCVAL = "AAAADQAAACABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fIA=="; // 32 bytes, 01 to 20
const ACCOUNT_SCVAL =
  "AAAAEgAAAAAAAAAABwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=";
// TransactionMetaV3: return value i128 7878706; diagnostic events tracing
// harvest(178651) calling mint(178650) returning i128 9859848 with a mint contract
// event inside the mint frame; ledger changes removing and re-creating the
// temporary "Pail" entry plus a ttl row whose key hash is the real sha-256
// of the Pail ledger key, live until ledger 64121306; core_metrics counters
// and a v1 meta ext with the resource fee split
const RESULT_META_XDR =
  "AAAAAwAAAAAAAAAAAAAAAQAAAAMAAAACAAAABgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAEUGFpbAAAAAAAAAABAAAAAQAAAAkqN3ZPeQMnvPzkeOjhHEPM+0L39uNfeL07eE/5TOaVDQPSadoAAAAAAAAAAAAAAAEAAAAGAAAAAAAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAEUGFpbAAAAAAAAAADAAK52wAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAAtiEAAAAAAAAl/wAAAAAAAAAAAAAAAAAAAAoAAAAAAAAAAAAAAAAAeDgyAAAADgAAAAEAAAAAAAAAAAAAAAIAAAAAAAAAAwAAAA8AAAAHZm5fY2FsbAAAAAANAAAAINeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAADwAAAAdoYXJ2ZXN0AAAAABAAAAABAAAAAQAAAAMAArnbAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAADAAAADwAAAAdmbl9jYWxsAAAAAA0AAAAg15KLcsJwPM/q9+uf9O9NUEpVqLl5/JtFDqLIQrTRzmEAAAAPAAAABG1pbnQAAAAQAAAAAQAAAAEAAAADAAK52gAAAAEAAAAAAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAAAQAAAAAAAAABAAAADwAAAARtaW50AAAACgAAAAAAAAAAAAAAAACWcwgAAAABAAAAAAAAAAAAAAACAAAAAAAAAAIAAAAPAAAACWZuX3JldHVybgAAAAAAAA8AAAAEbWludAAAAAoAAAAAAAAAAAAAAAAAlnMIAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAlmbl9yZXR1cm4AAAAAAAAPAAAAB2hhcnZlc3QAAAAACgAAAAAAAAAAAAAAAAB4ODIAAAABAAAAAAAAAAAAAAACAAAAAAAAAAIAAAAPAAAADGNvcmVfbWV0cmljcwAAAA8AAAAKcmVhZF9lbnRyeQAAAAAABQAAAAAAAAAYAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAAC3dyaXRlX2VudHJ5AAAAAAUAAAAAAAAAAQAAAAEAAAAAAAAAAAAAAAIAAAAAAAAAAgAAAA8AAAAMY29yZV9tZXRyaWNzAAAADwAAABBsZWRnZXJfcmVhZF9ieXRlAAAABQAAAAAAAAB0AAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAAEWxlZGdlcl93cml0ZV9ieXRlAAAAAAAABQAAAAAAAAB0AAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAACmVtaXRfZXZlbnQAAAAAAAUAAAAAAAAACQAAAAEAAAAAAAAAAAAAAAIAAAAAAAAAAgAAAA8AAAAMY29yZV9tZXRyaWNzAAAADwAAAA9lbWl0X2V2ZW50X2J5dGUAAAAABQAAAAAAAAfIAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAACGNwdV9pbnNuAAAABQAAAAAAnMcAAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAACG1lbV9ieXRlAAAABQAAAAAAyYkRAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAACAAAADwAAAAxjb3JlX21ldHJpY3MAAAAPAAAAEWludm9rZV90aW1lX25zZWNzAAAAAAAABQAAAAAAFC/4";

function detail(hash: string, successful: boolean) {
  return {
    hash,
    paging_token: "275000000000000000",
    successful,
    source_account: G1,
    operation_count: 2,
    created_at: "2026-08-24T10:00:00Z",
    fee_charged: "200",
    max_fee: "1000",
    ledger: 64000123,
    memo_type: "text",
    memo: "hello\u202Eworld",
    envelope_xdr: ENVELOPE_XDR,
    result_xdr: RESULT_XDR,
    fee_meta_xdr: "AAAAAgAAAAMFEEMETA=",
    source_account_sequence: "203069091936010245",
    fee_account: successful ? G1 : G2,
    signatures: ["c2ln", "bmF0dXJl"],
  };
}

function operations(hash: string) {
  return {
    _embedded: {
      records: [
        {
          id: "1",
          paging_token: "275000000000000001",
          transaction_hash: hash,
          transaction_successful: hash !== FAILED_HASH,
          type: "payment",
          source_account: G1,
          from: G1,
          to: G2,
          amount: "12.5000000",
          asset_type: "native",
        },
        {
          id: "2",
          paging_token: "275000000000000002",
          transaction_hash: hash,
          transaction_successful: hash !== FAILED_HASH,
          type: "invoke_host_function",
          source_account: G1,
          address: "",
          function: "HostFunctionTypeHostFunctionTypeInvokeContract",
          parameters: [
            { type: "Address", value: CONTRACT_SCVAL },
            { type: "Sym", value: TRANSFER_SCVAL },
          ],
          asset_balance_changes: [
            {
              type: "transfer",
              from: G1,
              to: G2,
              amount: "3.0000000",
              asset_type: "credit_alphanum4",
              asset_code: "USDC",
            },
          ],
        },
      ],
    },
  };
}

function sorobanOperations() {
  return {
    _embedded: {
      records: [
        {
          id: "1",
          paging_token: "276000000000000001",
          transaction_hash: SOROBAN_HASH,
          transaction_successful: true,
          type: "invoke_host_function",
          source_account: G1,
          address: "",
          function: "HostFunctionTypeHostFunctionTypeInvokeContract",
          parameters: [
            { type: "Address", value: CONTRACT_SCVAL },
            { type: "Sym", value: HARVEST_SCVAL },
            { type: "U32", value: U32_SCVAL },
            { type: "I128", value: I128_SCVAL },
            { type: "Vec", value: VEC_SCVAL },
            { type: "Address", value: ACCOUNT_SCVAL },
          ],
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
  if (request.method !== "getTransaction") {
    return route.abort();
  }
  const found = request.params?.hash === SOROBAN_HASH;
  return route.fulfill({
    json: {
      jsonrpc: "2.0",
      id: request.id,
      result: found
        ? { status: "SUCCESS", resultMetaXdr: RESULT_META_XDR }
        : { status: "NOT_FOUND" },
    },
  });
}

function effects() {
  return {
    _embedded: {
      records: [
        {
          id: "e1",
          _links: {
            operation: { href: "https://horizon.stellar.org/operations/1" },
          },
          type: "account_debited",
          account: G1,
          amount: "12.5000000",
          asset_type: "native",
        },
        {
          id: "e2",
          _links: {
            operation: { href: "https://horizon.stellar.org/operations/2" },
          },
          type: "account_credited",
          account: G2,
          amount: "12.5000000",
          asset_type: "native",
        },
        {
          // Horizon names the calling account here too, so the row must
          // read the contract field to say whose balance moved
          id: "e3",
          _links: {
            operation: { href: "https://horizon.stellar.org/operations/2" },
          },
          type: "contract_credited",
          account: G1,
          contract: CONTRACT,
          amount: "3.0000000",
          asset_type: "native",
        },
      ],
    },
  };
}

function horizonHandler(route: Route) {
  const url = route.request().url();
  if (url.includes("/effects")) {
    return route.fulfill({ json: effects() });
  }
  if (url.includes(`/transactions/${HASH}/operations`)) {
    return route.fulfill({ json: operations(HASH) });
  }
  if (url.includes(`/transactions/${HASH}`)) {
    return route.fulfill({ json: detail(HASH, true) });
  }
  if (url.includes(`/transactions/${FAILED_HASH}/operations`)) {
    return route.fulfill({ json: operations(FAILED_HASH) });
  }
  if (url.includes(`/transactions/${FAILED_HASH}`)) {
    return route.fulfill({
      json: { ...detail(FAILED_HASH, false), result_xdr: FAILED_RESULT_XDR },
    });
  }
  if (url.includes(`/transactions/${SOROBAN_HASH}/operations`)) {
    return route.fulfill({ json: sorobanOperations() });
  }
  if (url.includes(`/transactions/${SOROBAN_HASH}`)) {
    return route.fulfill({
      json: { ...detail(SOROBAN_HASH, true), operation_count: 1 },
    });
  }
  if (url.includes(`/transactions/${MALFORMED_HASH}`)) {
    // a provider answering 200 with a body of the wrong shape
    return route.fulfill({ json: { _embedded: { records: [] } } });
  }
  if (url.includes("/transactions/")) {
    return route.fulfill({ status: 404, json: { status: 404 } });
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

/** What the transaction did, in one line below its title. */
const sentence = (page: Page) =>
  page.getByRole("main").getByRole("paragraph").first();

const panel = (page: Page, name: string) =>
  page.locator('[data-slot="panel"]', {
    has: page.getByRole("heading", { name, exact: true }),
  });

test("renders the overview and decoded operations", async ({ page }) => {
  await page.goto(`/tx/${HASH}`);

  await expect(title(page)).toHaveText("Transaction succeeded");
  // the sentence below it tells the first step and counts the others
  await expect(sentence(page)).toHaveText(
    /^GADQ\.\.\.OZPI ?sent 12\.5 ?XLM ?stellar\.org ?to ?GAEQ\.\.\.SH7S ?and 1 more operation$/,
  );
  await expect(page.getByText(HASH)).toBeVisible();
  // everything it did, step by step
  const steps = panel(page, "Step by step").getByRole("listitem");
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0)).toContainText(/^Payment.*sent 12\.5/);
  await expect(steps.nth(1)).toContainText(/^Contract call.*called.*transfer/);
  // and who had more or less afterwards
  await expect(panel(page, "What changed")).toContainText("-12.5");
  await expect(panel(page, "What changed")).toContainText("+12.5");
  await expect(page.getByText("203069091936010245")).toBeVisible();
  await expect(page.getByText("c2ln")).toBeVisible();
  await expect(page.getByText("bmF0dXJl")).toBeVisible();
  await expect(page.getByRole("link", { name: "64,000,123" })).toBeVisible();
  await expect(page.getByText("0.00002 XLM")).toBeVisible();
  await expect(page.getByText("hello\uFFFDworld")).toBeVisible();
  await expect(page.getByText("Aug 24, 2026, 10:00:00 UTC")).toBeVisible();

  await page.getByRole("tab", { name: "Operations" }).click();
  // every operation is told as a sentence
  const operation = page.getByRole("row");
  await expect(operation).toHaveCount(3);
  await expect(operation.nth(1)).toContainText(
    /^Payment.*sent 12\.5 ?XLM.*to ?GAEQ\.\.\.SH7S ?$/,
  );
  await expect(operation.nth(2)).toContainText(
    /^Contract call.*called ?transfer.*on ?CDLZ\.\.\.CYSC/,
  );

  await page.getByRole("tab", { name: "Balance changes" }).click();
  await expect(
    page.getByRole("columnheader", { name: "Holder" }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Amount" }),
  ).toBeVisible();
  // the summary settles the effects into one signed total per account,
  // and the table below still itemises every movement
  await expect(page.getByText("Net change")).toBeVisible();
  await expect(page.getByRole("table").getByText("-12.5 XLM")).toBeVisible();
  await expect(page.getByRole("table").getByText("+12.5 XLM")).toBeVisible();
  // a contract movement is attributed to the contract, never to the caller
  await expect(page.getByRole("table").getByText("CAS5...64B3")).toBeVisible();
  // each movement names the operation it came out of
  await expect(
    page.getByRole("columnheader", { name: "From operation" }),
  ).toBeVisible();
  await expect(page.getByRole("table").getByText("Payment")).toBeVisible();

  await page.getByRole("tab", { name: "XDR" }).click();
  await expect(page.getByText("Envelope", { exact: true })).toBeVisible();
  await expect(page.getByText(ENVELOPE_XDR)).toBeVisible();
  await expect(page.getByText("Fee meta")).toBeVisible();
  const labLink = page.getByRole("link", { name: "Decode in Stellar Lab" });
  await expect(labLink.first()).toBeVisible();
  // assert what the lab actually receives. it reads the raw query string,
  // so nothing is percent-encoded, and its escape character is a slash,
  // which base64 also uses: an unescaped slash truncates the blob
  const href = (await labLink.first().getAttribute("href")) ?? "";
  const state = href.slice(href.indexOf("?$=") + 3);
  expect(state).toContain(`blob=${ENVELOPE_XDR.replaceAll("/", "//")}`);
  expect(state).toContain("type=TransactionEnvelope");
  expect(state).not.toContain("%");

  await page.getByRole("tab", { name: "Decoded" }).click();
  // the blob is walked into real fields, with the source account as a
  // strkey and the 64-bit sequence number kept as text
  await expect(
    page.getByText("source_account", { exact: false }).first(),
  ).toBeVisible();
  // raw key bytes came back out as a strkey, and the operation body as a
  // named variant, so the walk really decoded rather than echoed
  await expect(
    page.getByText("GARCEIRCEIRC", { exact: false }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("payment", { exact: false }).first(),
  ).toBeVisible();
  await expect(page.getByText("seq_num", { exact: false })).toBeVisible();
  // every object is a disclosure, so a reader can fold a subtree away and
  // still see how many entries it holds
  const operations = page
    .locator("details.json-branch")
    .filter({ hasText: "operations" })
    .last();
  await expect(
    operations.getByText("destination", { exact: false }),
  ).toBeVisible();
  await operations.locator("summary").first().click();
  await expect(
    operations.getByText("destination", { exact: false }),
  ).toBeHidden();
});

test("decodes a contract call: function, arguments, and return value", async ({
  page,
}) => {
  await page.goto(`/tx/${SOROBAN_HASH}`);

  await expect(page.getByText("called")).toBeVisible();
  await expect(page.getByText("Function call", { exact: true })).toBeVisible();
  const signature = page.locator("code");
  await expect(signature).toContainText("harvest(");
  await expect(signature).toContainText("178651");
  await expect(signature).toContainText("4784129");
  // the return arrow is an icon, so the value follows the label it carries
  await expect(signature.getByLabel("returns")).toBeVisible();
  await expect(signature).toContainText("7878706");
  await expect(page.getByText("CDLZ...CYSC").first()).toBeVisible();

  // an address argument carries an identicon and a copy button; neither may
  // lift its text off the baseline of the expression around it
  const baselines = await page
    .locator("code")
    .first()
    .evaluate((code) => {
      const tops = new Set<number>();
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if ((node.textContent ?? "").trim() === "") continue;
        const parent = node.parentElement!;
        if (getComputedStyle(parent).verticalAlign === "sub") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        tops.add(Math.round(range.getBoundingClientRect().top * 2) / 2);
      }
      return [...tops];
    });
  expect(baselines).toHaveLength(1);

  await page.getByRole("tab", { name: "Trace" }).click();
  const trace = page.getByRole("tabpanel");
  await expect(trace).toContainText("harvest(178651");
  await expect(trace).toContainText("mint(178650");
  await expect(trace).toContainText("9859848");
  // the executed tree needs no auth disclaimer
  await expect(trace).not.toContainText("authorization");
  // the mint contract event sits inside the mint frame
  await expect(trace).toContainText("event");
  await expect(trace.getByText("mint", { exact: true })).toHaveCount(2);
  // ledger changes: removed and re-created Pail entry, plus a ttl bump
  await expect(trace).toContainText("State changes");
  await expect(trace).toContainText("removed");
  await expect(trace).toContainText("created");
  // the storage key is a symbol, shown bare with its sym tag, never quoted
  await expect(trace).toContainText("Pailsym");
  await expect(trace).toContainText("178651");
  await expect(trace).not.toContainText('"Pail"');
  await expect(trace).toContainText("removed temporary data");
  await expect(trace).toContainText("Storage lifetime");
  // the ttl key hash resolves to the Pail entry's contract and kind
  await expect(trace).toContainText("contract state");
  await expect(trace).toContainText("2a37764f...4ce6950d");
  await expect(trace).toContainText("kept until ledger 64,121,306");
  // the tree now says what it is, like every other block on the tab
  await expect(trace).toContainText("Call tree");
  await expect(trace.getByRole("link", { name: "64,121,306" })).toBeVisible();
  // measured resources from core_metrics and the fee split from the meta
  await expect(trace).toContainText("Resources");
  await expect(trace).toContainText("Entries read");
  await expect(trace).toContainText("24");
  await expect(trace).toContainText("Instructions");
  await expect(trace).toContainText("10,274,560");
  await expect(trace).toContainText("Memory used");
  await expect(trace).toContainText("13,207,825 B");
  await expect(trace).toContainText("Events emitted");
  await expect(trace).toContainText("9 (1,992 B)");
  await expect(trace).toContainText("Invoke time");
  await expect(trace).toContainText("1.32 ms");
  await expect(trace).toContainText("Resource fees");
  await expect(trace).toContainText(
    "46,625 non-refundable + 9,727 refundable + 0 rent stroops",
  );
  // the trace tab badge counts the executed calls
  await expect(page.getByRole("tab", { name: "Trace 2" })).toBeVisible();
});

test("call tree elbows point at the first line of a wrapped row", async ({
  page,
}) => {
  // narrow enough that a signature wraps but a shallower one does not
  await page.setViewportSize({ width: 500, height: 900 });
  await page.goto(`/tx/${SOROBAN_HASH}`);
  await page.getByRole("tab", { name: "Trace" }).click();
  // the overview also prints harvest(...), and the loading skeleton carries
  // the same section label, so the wait is for a decoded row of the tree
  await expect(
    page.getByRole("list", { name: "Function calls" }),
  ).toContainText("harvest(");

  const rows = await page.evaluate(() =>
    [...document.querySelectorAll("ol > li")].slice(0, 3).map((step) => {
      const top = step.getBoundingClientRect().top;
      const elbow = [...step.querySelectorAll("span")]
        .map((span) => span.getBoundingClientRect())
        .find((box) => box.height === 1 && box.width > 2);
      return {
        height: Math.round(step.getBoundingClientRect().height),
        elbow: elbow ? Math.round((elbow.top - top) * 100) / 100 : null,
      };
    }),
  );

  // a root call has no elbow of its own, so only nested rows are compared
  const nested = rows.filter((row) => row.elbow !== null);
  const wrapped = nested.find((row) => row.height > 45);
  const single = nested.find((row) => row.height < 45);
  expect(wrapped).toBeDefined();
  expect(single).toBeDefined();
  expect(wrapped?.elbow).toBe(single?.elbow);
});

for (const width of [800, 1280]) {
  test(`the loading rows land where the real rows will at ${width}px`, async ({
    page,
  }) => {
    // the two queries land one after the other, and the page must not move at
    // either step: not when the transaction arrives, not when its operations do
    let releaseTx = () => {};
    let releaseOps = () => {};
    const heldTx = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });
    const heldOps = new Promise<void>((resolve) => {
      releaseOps = resolve;
    });
    for (const pattern of HORIZON_PROVIDERS) {
      await page.route(pattern, async (route) => {
        const url = route.request().url();
        if (url.includes(`/transactions/${HASH}/operations`)) {
          await heldOps;
          return route.fulfill({ json: operations(HASH) });
        }
        if (
          url.includes(`/transactions/${HASH}`) &&
          !url.includes("/effects")
        ) {
          await heldTx;
          return route.fulfill({ json: detail(HASH, true) });
        }
        return horizonHandler(route);
      });
    }

    // the sentence takes two lines on the narrow screen and one on the wide
    // one, whatever fonts the machine has
    await page.setViewportSize({ width, height: 720 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tx/${HASH}`);
    // what follows depends on what the transaction did, so only the parts
    // every transaction has can be compared
    const labels = ["When", "Fee", "Ledger", "Operations", "What changed"];
    const loading = await boxesOf(page, labels);

    releaseTx();
    await expect(title(page)).toHaveText("Transaction succeeded");
    const settled = await boxesOf(page, labels);

    releaseOps();
    await expect(sentence(page)).toContainText("sent 12.5");
    const complete = await boxesOf(page, labels);

    expect(settled).toEqual(loading);
    expect(complete).toEqual(loading);
  });
}

async function boxesOf(page: Page, labels: string[]) {
  const boxes: Record<string, { x: number; y: number }> = {};
  for (const label of labels) {
    const box = await page
      .getByRole("tabpanel")
      .getByText(label, { exact: true })
      .first()
      .boundingBox();
    boxes[label] = { x: Math.round(box?.x ?? -1), y: Math.round(box?.y ?? -1) };
  }
  return boxes;
}

test("a memo that sends people to a reported website warns", async ({
  page,
}) => {
  const source = "https://github.com/soroscan-io/directory/issues/7";
  await labelWith(page, {
    domains: [
      {
        domain: "bad.example",
        note: "Asks its visitors for their recovery phrase.",
        source,
      },
    ],
  });
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().endsWith(`/transactions/${HASH}`)
        ? route.fulfill({
            json: { ...detail(HASH, true), memo: "10,000 XLM at bad.example!" },
          })
        : route.fallback(),
    );
  }
  await page.goto(`/tx/${HASH}`);

  await expect(
    page.getByText(
      "The website in the memo, bad.example, was reported: Asks its visitors for their recovery phrase.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Read the report" }),
  ).toHaveAttribute("href", source);
  await expect(panel(page, "About this transaction")).toContainText(
    "Reported website: 10,000 XLM at bad.example! (text)",
  );
});

test("the open tab travels in the url", async ({ page }) => {
  await page.goto(`/tx/${SOROBAN_HASH}?tab=trace`);
  await expect(
    page.getByRole("list", { name: "Function calls" }),
  ).toContainText("harvest(");
  await expect(page.getByRole("tab", { name: "Trace 2" })).toHaveAttribute(
    "data-state",
    "active",
  );

  await page.getByRole("tab", { name: "XDR" }).click();
  await expect(page).toHaveURL(/\?tab=xdr$/);

  // the overview is the bare url, so a shared link to it carries no query
  await page.getByRole("tab", { name: "Details" }).click();
  await expect(page).toHaveURL(`/tx/${SOROBAN_HASH}`);

  // the trace tab exists on every transaction, so the link opens it and the
  // panel explains itself rather than the page choosing another tab
  await page.goto(`/tx/${HASH}?tab=trace`);
  await expect(page.getByRole("tab", { name: "Trace" })).toHaveAttribute(
    "data-state",
    "active",
  );
  await expect(page.getByRole("tabpanel")).toContainText(
    "did not call a contract",
  );

  // a name that is not a tab at all still lands on the overview
  await page.goto(`/tx/${HASH}?tab=nonsense`);
  await expect(page.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "data-state",
    "active",
  );
});

test("a shared tab link never shows the overview on the way", async ({
  page,
}) => {
  // both queries are held, so every frame between the first paint and the
  // decoded trace can be inspected
  let releaseTx = () => {};
  let releaseOps = () => {};
  const heldTx = new Promise<void>((resolve) => {
    releaseTx = resolve;
  });
  const heldOps = new Promise<void>((resolve) => {
    releaseOps = resolve;
  });
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, async (route) => {
      const url = route.request().url();
      if (url.includes(`/transactions/${SOROBAN_HASH}/operations`)) {
        await heldOps;
        return route.fulfill({ json: sorobanOperations() });
      }
      if (url.includes(`/transactions/${SOROBAN_HASH}`)) {
        await heldTx;
        return route.fulfill({
          json: { ...detail(SOROBAN_HASH, true), operation_count: 1 },
        });
      }
      return horizonHandler(route);
    });
  }

  await page.goto(`/tx/${SOROBAN_HASH}?tab=trace`);
  // the placeholder already shows the call tree, not the overview
  await expect(page.getByText("Call tree")).toBeVisible();
  await expect(page.getByText("About this transaction")).toBeHidden();
  // what the reader asked for is on the page from the start
  await expect(page.getByText(SOROBAN_HASH)).toBeVisible();

  releaseTx();
  await expect(title(page)).toHaveText("Transaction succeeded");
  await expect(page.getByText("Call tree")).toBeVisible();
  await expect(page.getByText("About this transaction")).toBeHidden();
  await expect(page.getByText(SOROBAN_HASH)).toBeVisible();

  releaseOps();
  await expect(
    page.getByRole("list", { name: "Function calls" }),
  ).toContainText("harvest(");
  await expect(page.getByRole("tab", { name: "Trace 2" })).toHaveAttribute(
    "data-state",
    "active",
  );
});

test("the tab strip never gains or swaps a tab while loading", async ({
  page,
}) => {
  let releaseOps = () => {};
  const heldOps = new Promise<void>((resolve) => {
    releaseOps = resolve;
  });
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, async (route) => {
      if (route.request().url().includes("/operations")) {
        await heldOps;
        return route.fulfill({ json: sorobanOperations() });
      }
      return horizonHandler(route);
    });
  }

  await page.goto(`/tx/${SOROBAN_HASH}`);
  // the transaction itself is there, and what it did is not
  await expect(title(page)).toHaveText("Transaction succeeded");
  const tabs = page.getByRole("tab");
  const names = [
    "Details",
    "Trace",
    "Balance changes",
    /^Operations\s*1$/,
    "XDR",
    "Decoded",
  ];
  await expect(tabs).toHaveText(names);

  // the trace tab is there from the first paint, so only its count is added
  // once the operations answer
  releaseOps();
  await expect(tabs.nth(1)).toHaveText(/^Trace\s*2$/);
  await expect(tabs).toHaveText(names.with(1, /^Trace\s*2$/));
});

test("an old transaction gets its trace from the public ledger archive", async ({
  page,
}) => {
  // RPC has dropped the meta and the envelope carries no authorization
  // entries, so the archive is the only place a call tree can come from
  const { batch, hash } = await import("../src/lib/ledger-lake.fixture");
  const ARCHIVED = `/tx/${hash}`;

  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const url = route.request().url();
      if (url.includes(`${hash}/operations`)) {
        return route.fulfill({ json: sorobanOperations() });
      }
      if (url.endsWith(hash)) {
        return route.fulfill({
          json: { ...detail(hash, true), ledger: 63731687, operation_count: 1 },
        });
      }
      return horizonHandler(route);
    });
  }
  await page.route(LEDGER_ARCHIVE, (route) =>
    route.fulfill({
      body: Buffer.from(batch),
      contentType: "application/octet-stream",
    }),
  );

  await page.goto(`${ARCHIVED}?tab=trace`);

  const tree = page.getByRole("list", { name: "Function calls" });
  await expect(tree).toContainText("pay_with_token(");
  // the archive carries diagnostic events, so this is the execution itself,
  // nested calls and all, not a tree rebuilt from what was authorized
  await expect(tree).toContainText("swap_exact_tokens_for_tokens(");
  await expect(page.getByRole("tabpanel")).not.toContainText(
    "no record of how this ran",
  );

  // a token event says what it moved, in money rather than raw stroops
  await expect(tree).toContainText("5.903971 XLM");

  // every connector belongs to a row that is really there: a guide is drawn
  // in a column exactly when a later row is a sibling at that level
  const problems = await page.evaluate(() => {
    const LINE = 7; // half an identicon: the column a connector centres on
    const STEP = 24;
    const list = document.querySelector("ol[aria-label='Function calls']")!;
    const rows = [...list.children].map((row) => {
      const depth = Math.round(
        parseFloat(getComputedStyle(row).paddingInlineStart) / STEP,
      );
      const box = row.getBoundingClientRect();
      const boxes = [...row.querySelectorAll("span")].map((span) =>
        span.getBoundingClientRect(),
      );
      return {
        depth,
        height: box.height,
        verticals: boxes
          .filter((line) => line.width <= 1.5 && line.height > 2)
          .map((line) => ({
            x: Math.round(line.left - box.left),
            // a stem that reaches the bottom carries the branch onward
            full: line.bottom >= box.bottom - 1,
          })),
        elbows: boxes
          .filter((line) => line.height <= 1.5 && line.width > 2)
          .map((line) => Math.round(line.left - box.left)),
      };
    });

    const found: string[] = [];
    rows.forEach((row, index) => {
      const stem = row.depth > 0 ? LINE + (row.depth - 1) * STEP : null;
      if (stem !== null && !row.elbows.includes(stem)) {
        found.push(`row ${index}: elbow not at its own depth`);
      }
      const wanted: number[] = [];
      for (let level = 0; level < row.depth - 1; level++) {
        for (let next = index + 1; next < rows.length; next++) {
          if (rows[next].depth <= level) break;
          if (rows[next].depth === level + 1) {
            wanted.push(LINE + level * STEP);
            break;
          }
        }
      }
      const drawn = row.verticals
        .filter((line) => line.x !== stem)
        .map((line) => line.x);
      for (const column of wanted) {
        if (!drawn.includes(column)) {
          found.push(`row ${index}: guide missing at ${column}`);
        }
      }
      for (const column of drawn) {
        if (!wanted.includes(column)) {
          found.push(`row ${index}: guide hangs at ${column}`);
        }
      }

      // the row's own stem runs to the bottom only when a sibling follows
      if (stem !== null) {
        let hasSibling = false;
        for (let next = index + 1; next < rows.length; next++) {
          if (rows[next].depth < row.depth) break;
          if (rows[next].depth === row.depth) {
            hasSibling = true;
            break;
          }
        }
        const own = row.verticals.find((line) => line.x === stem);
        if (own !== undefined && own.full !== hasSibling) {
          found.push(
            `row ${index}: stem ${own.full ? "runs past" : "stops before"} a sibling that ${hasSibling ? "exists" : "does not"}`,
          );
        }
      }
    });
    return found;
  });

  expect(problems, problems.join("; ")).toEqual([]);

  // the branch drops out of the middle of the address it belongs to, so the
  // identicon of a parent and the line under it share one column
  const columns = await page.evaluate(() => {
    const list = document.querySelector("ol[aria-label='Function calls']")!;
    const [parent, child] = list.children;
    const icon = parent
      .querySelector("img, canvas, span[aria-hidden]")!
      .getBoundingClientRect();
    const stem = [...child.querySelectorAll("span")]
      .map((span) => span.getBoundingClientRect())
      .find((box) => box.width <= 1.5 && box.height > 2)!;
    const round = (value: number) => Math.round(value * 100) / 100;
    return {
      icon: round(
        icon.left + icon.width / 2 - parent.getBoundingClientRect().left,
      ),
      stem: round(
        stem.left + stem.width / 2 - child.getBoundingClientRect().left,
      ),
    };
  });

  expect(columns.stem).toBe(columns.icon);
});

/**
 * A real mainnet call from a ledger closed under protocol 30. RPC no longer
 * has it, so what happened in it comes out of the archive.
 */
async function serveArchivedCall(page: Page, isSuccessful: boolean) {
  const { batch, envelope, hash, ledger } =
    await import("../src/lib/ledger-lake-protocol30.fixture");
  const operation = {
    id: "282958119112814593",
    paging_token: "282958119112814593",
    transaction_hash: hash,
    type: "invoke_host_function",
    source_account: "GDIOCL3XM7K7F7PFD3XFFX4TYXU6A57ZX4X4KL7PKGOT62XTY36TDGQZ",
    address: "",
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      {
        type: "Address",
        value: "AAAAEgAAAAForEwUfF9s/8AjRoMIGC6LQqq7/jJH4TLCBMC8L0hepQ==",
      },
      { type: "Sym", value: "AAAADwAAAAh3aXRoZHJhdw==" },
      {
        type: "Address",
        value: "AAAAEgAAAAGt785ZruUpaPdgYdSUwlJbdWWfpClqZfSZ7ynlZHfklg==",
      },
      {
        type: "Address",
        value: "AAAAEgAAAAAAAAAA1HIdrPs6Q6FKEA35Zya/numH0SAbwY5/Tt4JJZdkASI=",
      },
      { type: "I128", value: "AAAACgAAAAAAAAAAAAAAADb5LmA=" },
    ],
  };

  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const url = route.request().url();
      if (url.includes(`${hash}/operations`)) {
        return route.fulfill({ json: { _embedded: { records: [operation] } } });
      }
      if (url.endsWith(hash)) {
        return route.fulfill({
          json: {
            ...detail(hash, isSuccessful),
            ledger,
            operation_count: 1,
            envelope_xdr: envelope,
          },
        });
      }
      return horizonHandler(route);
    });
  }
  await page.route(LEDGER_ARCHIVE, (route) =>
    route.fulfill({
      body: Buffer.from(batch),
      contentType: "application/octet-stream",
    }),
  );
  return hash;
}

test("a protocol 30 transaction authorized with address v2 credentials traces from the archive", async ({
  page,
}) => {
  const hash = await serveArchivedCall(page, true);

  await page.goto(`/tx/${hash}?tab=trace`);

  const tree = page.getByRole("list", { name: "Function calls" });
  await expect(tree).toContainText("withdraw(");
  await expect(tree).toContainText("submit(");
  await expect(tree).toContainText("get_reserve(");
  await expect(page.getByRole("tabpanel")).not.toContainText(
    "no record of how this ran",
  );

  await page.getByRole("tab", { name: "XDR" }).click();
  await page.getByRole("tab", { name: "Decoded" }).click();
  await expect(
    page.getByText("address_v2", { exact: false }).first(),
  ).toBeVisible();
});

for (const [isSuccessful, result] of [
  [true, "went through shows its answer"],
  [false, "failed has no answer to show"],
] as const) {
  test(`an old call that ${result}`, async ({ page }) => {
    const hash = await serveArchivedCall(page, isSuccessful);

    await page.goto(`/tx/${hash}?tab=trace`);
    // the archive has answered once the tree is there
    await expect(
      page.getByRole("list", { name: "Function calls" }),
    ).toContainText("withdraw(");
    await page.getByRole("tab", { name: "Details" }).click();

    const call = panel(page, "Function call");
    await expect(call).toContainText("withdraw(");
    await expect(call.getByText("803903659")).toHaveCount(isSuccessful ? 1 : 0);
  });
}

test("an answer that nobody can read breaks only its own part", async ({
  page,
}) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/effects")
        ? route.fulfill({ json: { type: "maintenance" } })
        : horizonHandler(route),
    );
  }

  await page.goto(`/tx/${HASH}`);

  await expect(panel(page, "What changed")).toContainText(
    "Could not load what it changed",
  );
  await expect(title(page)).toHaveText("Transaction succeeded");
  await expect(panel(page, "Step by step").getByRole("listitem")).toHaveCount(
    2,
  );
});

test("operations that could not be loaded are not taken for none", async ({
  page,
}) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/operations")
        ? route.abort()
        : route.fallback(),
    );
  }
  const failure = "Could not load what this transaction did.";
  await page.goto(`/tx/${SOROBAN_HASH}`);
  await expect(panel(page, "Step by step")).toContainText(failure);

  await page.getByRole("tab", { name: "Trace" }).click();
  await expect(page.getByRole("tabpanel")).toContainText(failure);
  await expect(page.getByText("did not call a contract")).toBeHidden();
});

test("a transaction found before its operations waits for them", async ({
  page,
}) => {
  let isWritten = false;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      !isWritten && route.request().url().includes("/operations")
        ? route.fulfill({ status: 404, json: { status: 404 } })
        : route.fallback(),
    );
  }
  await page.clock.install();
  await page.goto(`/tx/${SOROBAN_HASH}?tab=trace`);
  await expect(title(page)).toHaveText("Transaction succeeded");
  await expect(page.getByText("did not call a contract")).toBeHidden();
  await expect(page.getByText("Could not load")).toBeHidden();

  isWritten = true;
  await page.clock.runFor(5_500);
  await expect(page.getByRole("tabpanel")).toContainText("mint(178650");
});

test("a muxed contract argument shows its W address", async ({ page }) => {
  // constructed: the SEP-23 muxed contract test vector as a call argument
  const muxedContractScVal =
    "AAAAEgAAAAWAAAAAAAAAAD8MNL+TrQ2ZcdBMzJD3BVEcg4qtlzSkovsNegP8f+ia";
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      if (route.request().url().includes(`${SOROBAN_HASH}/operations`)) {
        const body = sorobanOperations();
        body._embedded.records[0].parameters = [
          { type: "Address", value: CONTRACT_SCVAL },
          { type: "Sym", value: TRANSFER_SCVAL },
          { type: "Address", value: muxedContractScVal },
        ];
        return route.fulfill({ json: body });
      }
      return horizonHandler(route);
    });
  }

  await page.goto(`/tx/${SOROBAN_HASH}`);

  const signature = page.locator("code").first();
  await expect(signature).toContainText("transfer(");
  await expect(signature.getByText("WA7Q...CWJY")).toBeVisible();
  await expect(
    signature.getByLabel(
      "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAACWJY",
    ),
  ).toBeVisible();
});

test("an address in the decoded data leads to its page", async ({ page }) => {
  await page.goto(`/tx/${HASH}?tab=decoded`);
  const link = page.getByRole("tabpanel").getByRole("link");
  await expect(link.first()).toHaveAccessibleName(/^G[A-Z2-7]{55}$/);
  const address = await link.first().getAttribute("aria-label");
  await link.first().click();
  await expect(page).toHaveURL(`/account/${address}`);
});

for (const width of [320, 390]) {
  test(`every tab and a long argument fit a ${width}px screen`, async ({
    page,
  }) => {
    for (const pattern of HORIZON_PROVIDERS) {
      await page.route(pattern, (route) => {
        if (route.request().url().includes(`${SOROBAN_HASH}/operations`)) {
          const body = sorobanOperations();
          body._embedded.records[0].parameters = [
            { type: "Address", value: CONTRACT_SCVAL },
            { type: "Sym", value: HARVEST_SCVAL },
            { type: "Bytes", value: BYTES_SCVAL },
          ];
          return route.fulfill({ json: body });
        }
        return horizonHandler(route);
      });
    }
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tx/${SOROBAN_HASH}`);

    await expect(page.locator("code").first()).toContainText("1f20bytes");
    await expect(page.getByRole("tab")).toHaveCount(6);
    for (const tab of await page.getByRole("tab").all()) {
      await expect(tab).toBeInViewport({ ratio: 1 });
    }
    expect(await sideways(page)).toEqual([]);

    // nothing of a tab hides at the side, least of all an amount
    const inTabs = {
      Trace: page.getByRole("heading", { name: "Resources" }),
      "Balance changes": page.getByRole("table"),
      Operations: page.getByRole("table"),
      XDR: page.getByText("Fee meta"),
      Decoded: page.getByText("sequence_number").or(page.getByText("fee")),
    };
    for (const [name, content] of Object.entries(inTabs)) {
      await page.getByRole("tab", { name }).click();
      await expect(content.first()).toBeVisible();
      expect(await sideways(page), name).toEqual([]);
    }
  });
}

test("the longest amount of the widest token fits a small phone", async ({
  page,
}) => {
  const token = {
    asset_type: "credit_alphanum12",
    asset_code: "W".repeat(12),
    asset_issuer: G1,
  };
  const amount = "922337203685.4775807";
  const [operation] = operations(HASH)._embedded.records;
  const answers = {
    "/operations": [{ ...operation, ...token, amount }],
    "/effects": [
      { type: "account_credited", account: G2, amount, ...token },
      { type: "account_debited", account: G1, amount, ...token },
    ],
  };
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname } = new URL(route.request().url());
      const records = Object.entries(answers).find(([list]) =>
        pathname.endsWith(list),
      )?.[1];
      return records === undefined
        ? route.fallback()
        : route.fulfill({ json: { _embedded: { records } } });
    });
  }
  await page.setViewportSize({ width: 320, height: 800 });
  for (const tab of ["details", "balance-changes", "operations"]) {
    await page.goto(`/tx/${HASH}?tab=${tab}`);
    await expect(page.getByRole("tabpanel")).toContainText(token.asset_code);
    expect(await sideways(page), tab).toEqual([]);
  }
});

/** Gives this many effects of 1 XLM each, in pages like Horizon does. */
async function serveManyEffects(page: Page, count: number) {
  const [first] = effects()._embedded.records;
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (!pathname.endsWith("/effects")) {
        return horizonHandler(route);
      }
      const start = Number(searchParams.get("cursor") ?? 0);
      const length = Math.min(Number(searchParams.get("limit")), count - start);
      const records = Array.from({ length }, (_, index) => ({
        ...first,
        amount: "1.0000000",
        paging_token: String(start + index + 1),
      }));
      return route.fulfill({ json: { _embedded: { records } } });
    });
  }
}

test("a total counts every part of a long transaction", async ({ page }) => {
  await serveManyEffects(page, 450);
  await page.goto(`/tx/${HASH}`);

  const changed = panel(page, "What changed");
  await expect(changed).toContainText("-450");
  await expect(changed).not.toContainText("very long");
});

test("a transaction that is too long to count says so", async ({ page }) => {
  await serveManyEffects(page, 1300);
  await page.goto(`/tx/${HASH}`);

  const changed = panel(page, "What changed");
  await expect(changed).toContainText("-1,000");
  await expect(changed).toContainText("Only its first 1,000 effects");
});

test("an offer that found a taker shows what both sides have now", async ({
  page,
}) => {
  const asset = { asset_type: "credit_alphanum4", asset_code: "BTCZ" };
  const trade = {
    id: "e1",
    type: "trade",
    account: G1,
    bought_amount: "109.6498754",
    bought_asset_type: asset.asset_type,
    bought_asset_code: asset.asset_code,
    bought_asset_issuer: G2,
    sold_amount: "0.0542739",
    sold_asset_type: "native",
  };
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().includes("/effects")
        ? route.fulfill({ json: { _embedded: { records: [trade] } } })
        : horizonHandler(route),
    );
  }
  await page.goto(`/tx/${HASH}`);

  const changed = panel(page, "What changed");
  await expect(changed).toContainText("+109.6498754");
  await expect(changed).toContainText("-0.0542739");
  // anybody can name a token BTCZ, so it says whose this one is
  await expect(changed.getByText(/^G\w{3}\.\.\.\w{4}$/)).toHaveCount(2);
});

test("a failed transaction says why, and which operation it was", async ({
  page,
}) => {
  await page.goto(`/tx/${FAILED_HASH}`);

  await expect(title(page)).toHaveText("Transaction failed");
  // nothing of it took effect, so the page never says that it did
  await expect(sentence(page)).toContainText("tried to send 12.5");
  await expect(page.getByText(/sent 12\.5/)).toHaveCount(0);
  await expect(panel(page, "What changed")).toHaveCount(0);
  const reason = page.getByRole("region", { name: "Why it failed" });
  await expect(reason).toContainText("less than the minimum the sender");
  await expect(reason).toContainText("This was operation 2 of 2.");
  await expect(reason).toContainText("PATH_PAYMENT_STRICT_SEND_UNDER_DESTMIN");
  await expect(
    page.getByRole("main").getByRole("button", { name: "Why did this fail?" }),
  ).toBeVisible();
  await expect(page.getByText("Fee paid by")).toBeVisible();

  await reason.getByRole("link", { name: "See all operations" }).click();
  const rows = page.getByRole("row");
  await expect(rows.nth(1)).toContainText("Undone with the rest");
  await expect(rows.nth(2)).toContainText("less than the minimum the sender");
});

test("a failed transaction without a readable result still says so", async ({
  page,
}) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().endsWith(`/transactions/${FAILED_HASH}`)
        ? route.fulfill({
            json: { ...detail(FAILED_HASH, false), result_xdr: "AAAA" },
          })
        : horizonHandler(route),
    );
  }
  await page.goto(`/tx/${FAILED_HASH}`);

  await expect(
    page.getByText("The public servers did not send the reason."),
  ).toBeVisible();
});

test("an unknown hash explains ingestion lag instead of a bare 404", async ({
  page,
}) => {
  await page.goto(`/tx/${"aaaa".repeat(16)}`);

  await expect(
    page.getByRole("heading", { name: "This transaction cannot be found" }),
  ).toBeVisible();
  await expect(page.getByText("It was sent just now.")).toBeVisible();
  await expect(page.getByText("Ask AI")).toHaveCount(0);
});

test("a malformed hash is rejected before any request", async ({ page }) => {
  await expectNoLookup(page, "/tx/not-a-hash", "not-a-hash");

  await expect(title(page)).toHaveText("Not a valid transaction hash");
});

test("a malformed provider body degrades instead of crashing the page", async ({
  page,
}) => {
  const crashes: string[] = [];
  page.on("pageerror", (error) => crashes.push(String(error)));

  await page.goto(`/tx/${MALFORMED_HASH}`);

  await expect(
    page.getByRole("heading", { name: "Could not load this transaction" }),
  ).toBeVisible();
  await expect(page.getByText("Something broke")).toHaveCount(0);
  expect(crashes).toEqual([]);
});

test("hovering an address reveals it in full and marks its other occurrences", async ({
  page,
}) => {
  await page.goto(`/tx/${HASH}`);

  // the summary line is the last thing the operations query paints, so
  // waiting for it keeps a later render from adding addresses after the
  // count and before the hover
  await expect(sentence(page)).toContainText("sent 12.5");
  await expect(panel(page, "What changed")).toContainText("+12.5");
  const instances = page.locator(`[data-address="${G1}"]`);
  const total = await instances.count();
  expect(total).toBeGreaterThan(1);

  // nothing is marked until a reader points at one of them
  await expect(page.locator("[data-match]")).toHaveCount(0);

  await instances.first().hover();

  await expect(page.locator(`[data-address="${G1}"][data-match]`)).toHaveCount(
    total,
  );
  // a different account on the same page stays unmarked
  await expect(page.locator(`[data-address="${G2}"][data-match]`)).toHaveCount(
    0,
  );
  // and the untruncated value is readable without copying it out
  await expect(page.getByRole("tooltip")).toContainText(G1);

  await page.mouse.move(0, 0);
  await expect(page.locator("[data-match]")).toHaveCount(0);
});

test("hovering an asset underlines every mention of the same token", async ({
  page,
}) => {
  await page.goto(`/tx/${HASH}`);

  await expect(sentence(page)).toContainText("sent 12.5");
  // the balance-changes tab names the same asset on both sides of the move,
  // so the page carries more than one mention of it
  await page.getByRole("tab", { name: "Balance changes" }).click();
  // wait for the tab's mentions to settle before comparing counts
  await expect(panel(page, "Every change").getByRole("row")).toHaveCount(4);
  const mentions = page.locator('[data-asset="XLM"]');
  const total = await mentions.count();
  expect(total).toBeGreaterThan(1);

  await expect(page.locator("[data-asset-match]")).toHaveCount(0);

  await mentions.first().hover();
  await expect(
    page.locator('[data-asset="XLM"][data-asset-match]'),
  ).toHaveCount(total);

  await page.mouse.move(0, 0);
  await expect(page.locator("[data-asset-match]")).toHaveCount(0);
});

test("says which kind of signature a smart account gave", async ({ page }) => {
  for (const pattern of HORIZON_PROVIDERS) {
    await page.route(pattern, (route) =>
      route.request().url().endsWith(`/transactions/${SOROBAN_HASH}`)
        ? route.fulfill({
            json: {
              ...detail(SOROBAN_HASH, true),
              operation_count: 1,
              envelope_xdr: SMART_ACCOUNT_ENVELOPE_XDR,
              signatures: [],
            },
          })
        : route.fallback(),
    );
  }
  await page.route(
    INDEXER.replace("**", `transactions/${SOROBAN_HASH}`),
    (route) =>
      route.fulfill({
        json: { signatures: [{ signer: CONTRACT, type: "ml_dsa_65" }] },
      }),
  );
  await page.goto(`/tx/${SOROBAN_HASH}`);
  await expect(page.getByText("ML-DSA-65")).toBeVisible();
  await page
    .getByRole("link", { name: "See all post-quantum signatures" })
    .click();
  await expect(page).toHaveURL("/contracts/post-quantum");
});

test("on testnet too, where there is no list of them", async ({ page }) => {
  await page.route("https://horizon-testnet.stellar.org/**", (route) =>
    route.request().url().endsWith(`/transactions/${SOROBAN_HASH}`)
      ? route.fulfill({
          json: {
            ...detail(SOROBAN_HASH, true),
            operation_count: 1,
            envelope_xdr: SMART_ACCOUNT_ENVELOPE_XDR,
            signatures: [],
          },
        })
      : route.fallback(),
  );
  await page.route(
    INDEXER.replace("**", `testnet/transactions/${SOROBAN_HASH}`),
    (route) =>
      route.fulfill({
        json: { signatures: [{ signer: CONTRACT, type: "ml_dsa_65" }] },
      }),
  );
  await page.goto(`/tx/${SOROBAN_HASH}?network=testnet`);
  await expect(page.getByText("ML-DSA-65")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "See all post-quantum signatures" }),
  ).toHaveCount(0);
});

test("an address is a link to the entity it names", async ({ page }) => {
  await page.goto(`/tx/${HASH}`);

  const link = page.getByRole("link", { name: G2 });
  await expect(link.first()).toBeVisible();

  await link.first().click();

  await expect(page).toHaveURL(new RegExp(`/account/${G2}$`));
  await expect(title(page)).toHaveText("Account");
});
