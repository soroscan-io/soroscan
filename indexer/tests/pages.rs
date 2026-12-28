//! The pages over HTTP, with servers of the test in place of the public ones.

#![allow(
  clippy::unwrap_used,
  clippy::indexing_slicing,
  clippy::arithmetic_side_effects
)]

#[allow(dead_code)] // the tests of the index need all of it
mod stored;

use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE, HOST, USER_AGENT};
use axum::http::{Request, StatusCode, Uri};
use axum::response::Response;
use deadpool_postgres::Pool;
use futures_util::FutureExt;
use futures_util::future::join_all;
use jiff::{SignedDuration, Timestamp};
use reqwest::Url;
use serde_json::{Value, json};
use soroscan_indexer::pages::{Pages, Settings, routes};
use soroscan_indexer::server::{Limits, serve};
use soroscan_indexer::store::{Progress, Row, connect};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use stellar_strkey::Contract;
use stored::{CONTRACT, row, with_store};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::sleep;
use tower::ServiceExt;

const EXCHANGE: &str = "GASTAO2GKFOGO4T5RCJZ5KNUX7FNLYHL6YAQYFZCFU4EGTSZMRXXUDB4";
const NOBODY: &str = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const ROUTER: &str = "CCM2JL52YXINXZXR7QDREHJIGM7ESVC7NJ2YBC4WUGWLPQWN3DR65MAC";
const HASH: &str = "a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4";

const BROWSER: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0";
const CRAWLER: &str = "Mozilla/5.0 (compatible; Examplebot/1.0)";
const PREVIEW: &str = "Twitterbot/1.0";

const GENERAL: &str =
  "A Stellar transaction on Soroscan: operations, Soroban contract events, and fees, decoded.";
const EXACT: &str = "Example Exchange sent 5 XLM to GADQ...OZPI. The transaction succeeded on Dec 28, 2026, 02:45 UTC.";

// what a release can add to the page after it was built
const ADDED: &str = "<script defer src=\"/added.js\"></script>";

/// Says the same to everybody, and remembers what it was asked.
struct Fake {
  url: Url,
  says: Mutex<(u16, String)>,
  after: Mutex<Duration>,
  asked: Mutex<Vec<String>>,
}

impl Fake {
  async fn start() -> Arc<Self> {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let fake = Arc::new(Self {
      url: Url::parse(&url).unwrap(),
      says: Mutex::new((404, String::new())),
      after: Mutex::default(),
      asked: Mutex::default(),
    });
    let own = Arc::clone(&fake);
    let answer = move |uri: Uri| {
      let own = Arc::clone(&own);
      async move {
        own.asked.lock().unwrap().push(uri.to_string());
        let after = *own.after.lock().unwrap();
        sleep(after).await;
        let (status, body) = own.says.lock().unwrap().clone();
        (StatusCode::from_u16(status).unwrap(), body)
      }
    };
    let routes = Router::new().fallback(answer);
    tokio::spawn(serve(listener, routes, Limits::default()));
    fake
  }

  fn say(&self, status: u16, body: impl Into<String>) {
    *self.says.lock().unwrap() = (status, body.into());
  }

  fn asked(&self) -> usize {
    self.asked.lock().unwrap().len()
  }
}

/// The page of the app as it was built, in a folder that ends with the test.
struct Web(PathBuf);

impl Web {
  fn new() -> Self {
    let name = format!("soroscan_web_{:?}", std::thread::current().id());
    let web = std::env::temp_dir().join(format!("{name}_{}", std::process::id()));
    std::fs::create_dir_all(&web).unwrap();
    let web = Self(web);
    let built = include_str!("../../frontend/index.html");
    web.release(&built.replace("</head>", &format!("{ADDED}</head>")));
    web
  }

  fn page(&self) -> PathBuf {
    self.0.join("index.html")
  }

  fn release(&self, page: &str) {
    std::fs::write(self.page(), page).unwrap();
  }
}

impl Drop for Web {
  fn drop(&mut self) {
    let _ = std::fs::remove_dir_all(&self.0);
  }
}

struct Site {
  pages: Arc<Pages>,
  list: Arc<Fake>,
  horizon: Arc<Fake>,
  web: Web,
}

impl Site {
  async fn new(pool: Pool) -> Self {
    let (list, horizon, web) = (Fake::start().await, Fake::start().await, Web::new());
    let settings = Settings {
      web: web.0.clone(),
      list: list.url.clone(),
      horizon: horizon.url.clone(),
    };
    let site = Self {
      pages: Arc::new(Pages::new(pool, settings).unwrap()),
      list,
      horizon,
      web,
    };
    site.list.say(200, names());
    site.pages.renew().await;
    site
  }

  // nothing listens there, so there are no numbers
  async fn without_database() -> Self {
    Self::new(connect("postgres://nobody@127.0.0.1:1/none").unwrap()).await
  }

  async fn get(&self, path: &str, agent: &str) -> Response {
    let request = Request::get(path)
      .header(HOST, "soroscan.io")
      .header(USER_AGENT, agent)
      .body(Body::empty())
      .unwrap();
    let routes = routes(Arc::clone(&self.pages));
    routes.oneshot(request).await.unwrap()
  }

  async fn ask(&self, path: &str, agent: &str) -> (StatusCode, String) {
    let response = self.get(path, agent).await;
    let status = response.status();
    let body = whole(response).await.to_vec();
    (status, String::from_utf8(body).unwrap())
  }

  // where other tests run too, drawing may take longer than anybody waits, and
  // then it is there for the next one
  async fn picture(&self, path: &str, agent: &str) -> Response {
    for _ in 0..30 {
      let response = self.get(path, agent).await;
      if response.status() == StatusCode::OK {
        return response;
      }
      sleep(Duration::from_millis(500)).await;
    }
    panic!("no picture for {path}");
  }

  async fn page(&self, path: &str, agent: &str) -> String {
    let (status, page) = self.ask(path, agent).await;
    assert_eq!(status, StatusCode::OK, "{path}");
    page
  }

  async fn says(&self, path: &str, agent: &str) -> String {
    description(&self.page(path, agent).await)
  }

  // what is counted too late for the first one is there for one of the next
  async fn says_in_the_end(&self, path: &str, wanted: &str) {
    let mut says = String::new();
    for _ in 0..40 {
      says = self.says(path, CRAWLER).await;
      if says.ends_with(wanted) {
        return;
      }
      sleep(Duration::from_millis(250)).await;
    }
    panic!("{path} says {says}");
  }
}

fn names() -> String {
  let cases = include_str!("../../frontend/src/lib/page-texts.cases.json");
  let cases: Value = serde_json::from_str(cases).unwrap();
  cases["list"].to_string()
}

async fn whole(response: Response) -> Bytes {
  to_bytes(response.into_body(), 1 << 20).await.unwrap()
}

fn meta(page: &str, name: &str) -> String {
  let (_, rest) = page.split_once(&format!("=\"{name}\" content=\"")).unwrap();
  rest.split_once('"').unwrap().0.to_owned()
}

fn description(page: &str) -> String {
  meta(page, "description")
}

fn payment(asset: Value) -> String {
  let mut payment = json!({
    "type": "payment",
    "from": EXCHANGE,
    "to": NOBODY,
    "amount": "5.0000000",
    "asset_type": asset,
    "transaction_successful": true,
    "transaction": {
      "successful": true,
      "operation_count": 1,
      "ledger": 60_123_456,
      "created_at": "2026-12-28T02:45:10Z",
    },
  });
  payment["source_account"] = payment["from"].clone();
  json!({"_embedded": {"records": [payment]}}).to_string()
}

fn transaction(number: usize) -> String {
  format!("/tx/{number:064x}")
}

#[tokio::test]
async fn nothing_is_sent_before_the_list_is_read() {
  let site = Site::without_database().await;
  let settings = Settings {
    web: site.web.0.clone(),
    list: site.list.url.clone(),
    horizon: site.horizon.url.clone(),
  };
  let pool = connect("postgres://nobody@127.0.0.1:1/none").unwrap();
  let late = Site {
    pages: Arc::new(Pages::new(pool, settings).unwrap()),
    ..site
  };
  for path in ["/", "/sitemap.xml", &format!("/account/{EXCHANGE}")] {
    let (status, body) = late.ask(path, BROWSER).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{path}");
    assert_eq!(body, "not ready");
  }
  // it says nothing about addresses, only what the page is
  let other = late.page("/?network=testnet", BROWSER).await;
  assert!(other.contains("https://testnet.soroscan.io/"));

  late.pages.renew().await;
  let page = late.page(&format!("/account/{EXCHANGE}"), BROWSER).await;
  assert!(page.contains("<title>Example Exchange account GASTAO...XXUDB4 - Soroscan</title>"));
  assert_eq!(page.matches(ADDED).count(), 1);
  let sitemap = late.page("/sitemap.xml", CRAWLER).await;
  assert!(sitemap.contains(&format!("https://soroscan.io/account/{EXCHANGE}")));
}

#[tokio::test]
async fn a_broken_list_leaves_the_last_good_one() {
  let site = Site::without_database().await;
  let path = format!("/account/{EXCHANGE}");
  let good = site.page(&path, BROWSER).await;
  let huge = format!("{}{}", names(), " ".repeat(9 << 20));
  for (status, body) in [
    (500, "oops".to_owned()),
    (404, String::new()),
    (200, String::new()),
    (200, names().get(..names().len() / 2).unwrap().to_owned()),
    (200, json!({"names": [], "reports": []}).to_string()),
    (200, huge),
  ] {
    site.list.say(status, body);
    site.pages.renew().await;
    assert_eq!(site.page(&path, BROWSER).await, good);
  }
  let renamed = names().replace("Example Exchange", "Another Exchange");
  site.list.say(200, renamed);
  site.pages.renew().await;
  let says = site.says(&path, BROWSER).await;
  assert!(says.starts_with("Another Exchange is an exchange account"));
}

#[tokio::test]
async fn horizon_is_asked_for_previews_alone_and_once() {
  let site = Site::without_database().await;
  site.horizon.say(200, payment(json!("native")));
  let path = format!("/tx/{HASH}");
  for agent in [BROWSER, CRAWLER, ""] {
    assert_eq!(site.says(&path, agent).await, GENERAL);
  }
  assert_eq!(site.horizon.asked(), 0);

  *site.horizon.after.lock().unwrap() = Duration::from_millis(100);
  let previews = join_all((0..20).map(|_| site.says(&path, PREVIEW))).await;
  assert!(previews.iter().all(|says| says == EXACT), "{previews:?}");
  // what is known is for everybody
  assert_eq!(site.says(&path, CRAWLER).await, EXACT);
  let question = format!("/transactions/{HASH}/operations?order=asc&limit=1&join=transactions");
  assert_eq!(*site.horizon.asked.lock().unwrap(), [question]);

  // another network has its own transactions
  let path = format!("{path}?network=testnet");
  assert_eq!(site.says(&path, PREVIEW).await, GENERAL);
  assert_eq!(site.horizon.asked(), 1);
}

#[tokio::test]
async fn horizon_gets_few_questions_at_once() {
  let site = Site::without_database().await;
  site.horizon.say(200, payment(json!("native")));
  *site.horizon.after.lock().unwrap() = Duration::from_millis(100);
  let paths: Vec<String> = (0..40).map(transaction).collect();
  let says = join_all(paths.iter().map(|path| site.says(path, PREVIEW))).await;
  let known = says.iter().filter(|says| *says == EXACT).count();
  let others = says.iter().filter(|says| *says == GENERAL).count();
  assert_eq!((known, others, site.horizon.asked()), (16, 24, 16));
  // the others are asked about the next time
  assert_eq!(site.says(&transaction(39), PREVIEW).await, EXACT);
  assert_eq!(site.horizon.asked(), 17);
}

#[tokio::test]
async fn those_who_wait_leave_connections_to_all_others() {
  let site = Site::without_database().await;
  site.horizon.say(200, payment(json!("native")));
  *site.horizon.after.lock().unwrap() = Duration::from_millis(100);
  let path = format!("/tx/{HASH}");
  let mut waiting = Vec::new();
  for _ in 0..80 {
    let mut says = Box::pin(site.says(&path, PREVIEW));
    match (&mut says).now_or_never() {
      Some(says) => assert_eq!(says, GENERAL),
      None => waiting.push(says),
    }
  }
  assert_eq!(waiting.len(), 64);
  assert!(waiting.len() * 4 <= Limits::default().connections);
  let says = join_all(waiting).await;
  assert!(says.iter().all(|says| says == EXACT), "{says:?}");
  // they gave their places back
  assert_eq!(site.says(&transaction(1), PREVIEW).await, EXACT);
}

#[tokio::test]
async fn a_shared_link_comes_with_a_picture_of_its_page() {
  let site = Site::without_database().await;
  site.horizon.say(200, payment(json!("native")));
  let page = site.page(&format!("/tx/{HASH}"), PREVIEW).await;
  let picture = meta(&page, "og:image");
  assert_eq!(picture, meta(&page, "twitter:image"));
  let start = format!("https://soroscan.io/preview/tx/{HASH}.png?v=");
  assert!(picture.starts_with(&start), "{picture}");

  let path = picture.strip_prefix("https://soroscan.io").unwrap();
  let answer = site.picture(path, PREVIEW).await;
  assert_eq!(answer.headers()[CONTENT_TYPE], "image/png");
  assert_eq!(answer.headers()[CACHE_CONTROL], "public, max-age=86400");
  let drawn = whole(answer).await;
  // every png says how wide and how high it is
  assert_eq!(drawn[16..24], [0, 0, 4, 176, 0, 0, 2, 118]);
  // a chat may load it as a browser, and it is drawn and asked for only once
  assert_eq!(whole(site.picture(path, BROWSER).await).await, drawn);
  assert_eq!(site.horizon.asked(), 1);

  let account = format!("/preview/account/{EXCHANGE}.png");
  assert_ne!(whole(site.picture(&account, BROWSER).await).await, drawn);
}

#[tokio::test]
async fn a_picture_that_lacks_its_warning_is_kept_for_a_minute() {
  let account = include_str!("fixtures/horizon/account.json");
  let warned = account.replacen('{', r#"{"home_domain": "bad.example","#, 1);
  let site = Site::without_database().await;
  site.horizon.say(200, warned.clone());
  let page = site.page(&format!("/account/{NOBODY}"), PREVIEW).await;
  assert!(description(&page).starts_with("The website that this account names, bad.example,"));
  let picture = meta(&page, "og:image");
  let picture = picture.strip_prefix("https://soroscan.io").unwrap();
  let (path, _) = picture.split_once('?').unwrap();

  // one that was just started, at a moment without answers
  let late = Site::without_database().await;
  late.horizon.say(500, "oops");
  let without = late.picture(picture, PREVIEW).await;
  assert_eq!(without.headers()[CACHE_CONTROL], "public, max-age=60");
  // whoever loads it, what it has to say is asked for
  late.horizon.say(200, warned);
  let good = late.picture(picture, BROWSER).await;
  assert_eq!(good.headers()[CACHE_CONTROL], "public, max-age=86400");
  let good = whole(good).await;
  assert_ne!(good, whole(without).await);
  for path in [path.to_owned(), format!("{path}?v="), format!("{path}?v=0")] {
    let other = late.picture(&path, BROWSER).await;
    assert_eq!(other.headers()[CACHE_CONTROL], "public, max-age=60");
    assert_eq!(whole(other).await, good, "{path}");
  }
}

#[tokio::test]
async fn a_page_without_a_picture_of_its_own_gets_none() {
  let site = Site::without_database().await;
  for path in [
    "/preview/.png".to_owned(),
    "/preview/contracts.png".to_owned(),
    "/preview/contracts/post-quantum.png".to_owned(),
    "/preview/projects.png?tab=defi".to_owned(),
    "/preview/asset/FUND.png".to_owned(),
    "/preview/project/nothing.png".to_owned(),
    "/preview/account/nothing.png".to_owned(),
    "/preview/ledger/66221000.png".to_owned(),
    format!("/preview/tx/{HASH}.png"),
    format!("/preview/account/{EXCHANGE}"),
  ] {
    let (status, body) = site.ask(&path, BROWSER).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{path}");
    assert_eq!(body, "not ready");
  }
  // the ledger and the transaction could have had one
  assert_eq!(site.horizon.asked(), 2);
}

#[tokio::test]
async fn nobody_waits_long_for_a_picture() {
  let site = Site::without_database().await;
  let paths: Vec<String> = (0..12)
    .map(|number| format!("/preview/contract/{}.png", address([number; 32])))
    .collect();
  let start = Instant::now();
  let answers = join_all(paths.iter().map(|path| site.get(path, PREVIEW))).await;
  let waited = start.elapsed();
  assert!(waited < Duration::from_millis(3500), "{waited:?}");
  let drawn = answers
    .iter()
    .filter(|answer| answer.status() == StatusCode::OK);
  assert!(drawn.count() <= 8);
}

#[tokio::test]
async fn nobody_waits_long_for_a_slow_horizon() {
  let site = Site::without_database().await;
  site.horizon.say(200, payment(json!("native")));
  *site.horizon.after.lock().unwrap() = Duration::from_millis(2200);
  let path = format!("/tx/{HASH}");
  let start = Instant::now();
  assert_eq!(site.says(&path, PREVIEW).await, GENERAL);
  assert!(
    start.elapsed() < Duration::from_millis(2100),
    "{:?}",
    start.elapsed()
  );
  let start = Instant::now();
  assert_eq!(site.says(&path, BROWSER).await, GENERAL);
  assert!(start.elapsed() < Duration::from_millis(500));
  // the answer that came too late is there for the next one
  sleep(Duration::from_millis(1200)).await;
  assert_eq!(site.says(&path, PREVIEW).await, EXACT);
  assert_eq!(site.horizon.asked(), 1);
}

#[tokio::test]
async fn an_answer_that_is_none_changes_nothing() {
  let site = Site::without_database().await;
  let hidden = "<meta name=\"robots\" content=\"noindex\" />";
  let answers = [
    (404, String::new(), true),
    (
      200,
      json!({"_embedded": {"records": []}}).to_string(),
      false,
    ),
    (
      200,
      payment(json!({"a": 1})).replace("payment", "\\u0000<b>"),
      false,
    ),
    (410, String::new(), false),
    (500, "oops".to_owned(), false),
    (200, "<html>".to_owned(), false),
    (200, "[".repeat(5000), false),
    (200, " ".repeat(2 << 20), false),
  ];
  for (number, (status, body, is_hidden)) in answers.into_iter().enumerate() {
    site.horizon.say(status, body);
    let page = site.page(&transaction(number), PREVIEW).await;
    assert_eq!(page.contains(hidden), is_hidden, "{number}");
    assert!(!page.contains("<b>"));
  }
  assert_eq!(site.horizon.asked(), 8);
  // told to stop, it does
  site.horizon.say(429, "");
  for number in 100..110 {
    assert_eq!(site.says(&transaction(number), PREVIEW).await, GENERAL);
  }
  assert_eq!(site.horizon.asked(), 9);
}

#[tokio::test]
async fn what_the_public_server_really_says_is_read_right() {
  let site = Site::without_database().await;
  let account = include_str!("fixtures/horizon/account.json");
  let token = include_str!("fixtures/horizon/token.json");
  let transaction = include_str!("fixtures/horizon/transaction.json");
  let ledger = include_str!("fixtures/horizon/ledger.json");
  let circle = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
  let named = "was reported: Asks for the recovery phrase of its visitors.";
  for (path, body, says) in [
    (
      "/account/GAWPTHY6233GRWZZ7JXDMVXDUDCVQVVQ2SXCSTG3R3CNP5LQPDAHNBKL".to_owned(),
      account.to_owned(),
      "This account on Stellar holds 7.4 million XLM and 2 other tokens.".to_owned(),
    ),
    (
      format!("/asset/USDC-{circle}"),
      token.to_owned(),
      "USDC on Stellar, issued by GA5Z...KZVN. It has 2,652,335 holders and a supply of 448.3 million.".to_owned(),
    ),
    (
      "/tx/46c56b83b7a53d1213ba9bf714a74d38d16eaf6b95fc2ef49c4bbdc73502e199".to_owned(),
      transaction.to_owned(),
      "GCNO...XB5S called plant on CDL7...IGWA. The transaction succeeded on Dec 27, 2026, 19:37 UTC.".to_owned(),
    ),
    (
      "/ledger/66221000".to_owned(),
      ledger.to_owned(),
      "Stellar ledger 66,221,000 closed on Dec 27, 2026, 18:34 UTC. It has 238 transactions, of which 50 failed, and 382 operations.".to_owned(),
    ),
    // the same ones as if they named a website that was reported
    (
      format!("/account/{NOBODY}"),
      account.replacen('{', r#"{"home_domain": "www.bad.example","#, 1),
      format!("The website that this account names, bad.example, {named}"),
    ),
    (
      format!("/asset/USD-{circle}"),
      token.replace("circle.com", "bad.example"),
      format!("The website of this token, bad.example, {named}"),
    ),
    (
      format!("/tx/{HASH}"),
      transaction.replace(r#""memo_type": "none""#, r#""memo_type": "text", "memo": "at bad.example""#),
      format!("The website in the memo, bad.example, {named}"),
    ),
  ] {
    site.horizon.say(200, body);
    assert_eq!(site.says(&path, PREVIEW).await, says);
  }
}

fn address(key: [u8; 32]) -> String {
  Contract(key).to_string().as_str().to_owned()
}

// the calls of one contract, all of them so many hours ago
fn calls(key: [u8; 32], number: u8, function: &str, ago: i64) -> Vec<Row> {
  let closed_at = Timestamp::now() - SignedDuration::from_hours(ago);
  let ledger = 60_000_000 - u32::try_from(ago).unwrap() * 700;
  (0..number)
    .map(|hash| Row {
      contract: key,
      closed_at,
      ..row(ledger, hash, function, json!([]))
    })
    .collect()
}

#[tokio::test]
async fn contracts_are_counted_out_of_the_index() {
  with_store(|store| async move {
    let Contract(router) = Contract::from_string(ROUTER).unwrap();
    let rows = [
      calls(CONTRACT, 2, "exit", 30 * 24),
      calls(CONTRACT, 3, "enter", 50),
      calls(router, 7, "swap", 49),
      calls(router, 1, "swap", 0),
    ]
    .concat();
    store.save(&rows, Progress::Follow(60_000_000)).await.unwrap();
    let site = Site::new(store.pool().clone()).await;

    let since = calls(CONTRACT, 1, "", 30 * 24)[0].closed_at.strftime("%b %Y");
    let path = format!("/contract/{}", address(CONTRACT));
    let wanted = format!("A smart contract on Stellar. It was called 3 times in 7 days, the most with enter, and is in use since {since}.");
    site.says_in_the_end(&path, &wanted).await;
    let says = site.says(&format!("/contract/{ROUTER}"), CRAWLER).await;
    assert!(says.contains("It was called 7 times in 7 days, the most with swap"), "{says}");
    let says = site.says("/project/swap", CRAWLER).await;
    assert!(says.ends_with("The contracts were called 7 times in 7 days."), "{says}");
    // it may not even be there, also once somebody has looked for its calls
    let unknown = format!("/contract/{}", address([9; 32]));
    for seconds in [0, 1] {
      sleep(Duration::from_secs(seconds)).await;
      let page = site.page(&unknown, CRAWLER).await;
      assert!(description(&page).starts_with("A contract on Stellar: "));
      assert!(!page.contains("Calls in 7 days"));
    }
    // no preview is needed for any of this
    assert_eq!(site.horizon.asked(), 0);
    let ahead = site.page("/ledger/60100000", CRAWLER).await;
    assert!(ahead.contains("noindex"));
  })
  .await;
}

#[tokio::test]
async fn nobody_waits_long_for_a_slow_database() {
  with_store(|store| async move {
    // without a new one, the index would count as standing still
    let rows = [
      calls(CONTRACT, 3, "enter", 50),
      calls(CONTRACT, 1, "enter", 0),
    ]
    .concat();
    store
      .save(&rows, Progress::Follow(60_000_000))
      .await
      .unwrap();
    let site = Site::new(store.pool().clone()).await;
    let mut client = store.pool().get().await.unwrap();
    let lock = client.transaction().await.unwrap();
    lock.batch_execute("LOCK TABLE contracts").await.unwrap();
    let since = rows[0].closed_at.strftime("%b %Y");
    let path = format!("/contract/{}", address(CONTRACT));
    let start = Instant::now();
    let says = site.says(&path, CRAWLER).await;
    assert!(says.starts_with("A contract on Stellar: "), "{says}");
    assert!(start.elapsed() < Duration::from_millis(1200));
    lock.rollback().await.unwrap();
    let wanted =
      format!("It was called 3 times in 7 days, the most with enter, and is in use since {since}.");
    site.says_in_the_end(&path, &wanted).await;
  })
  .await;
}

#[tokio::test]
async fn an_index_that_stands_still_tells_no_numbers() {
  with_store(|store| async move {
    let rows = calls(CONTRACT, 3, "enter", 50);
    store
      .save(&rows, Progress::Follow(60_000_000))
      .await
      .unwrap();
    let site = Site::new(store.pool().clone()).await;
    let path = format!("/contract/{}", address(CONTRACT));
    for path in [path.as_str(), "/contracts", "/", "/ledger/60100000"] {
      site.says(path, CRAWLER).await;
      sleep(Duration::from_millis(200)).await;
      let page = site.page(path, CRAWLER).await;
      assert!(!page.contains("called 3"), "{path}");
      assert!(!page.contains("enter"), "{path}");
      assert!(!page.contains("noindex"), "{path}");
    }
  })
  .await;
}

#[tokio::test]
async fn a_release_counts_from_the_next_page_on() {
  let site = Site::without_database().await;
  let page = std::fs::read_to_string(site.web.page()).unwrap();
  site.web.release(&page.replace("/added.js", "/newer.js"));
  assert!(site.page("/", BROWSER).await.contains("/newer.js"));
  for broken in [
    "",
    "<html></html>",
    &page.replace("<div id=\"root\">", "<div>"),
  ] {
    site.web.release(broken);
    let (status, body) = site.ask("/", BROWSER).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body, "not ready");
  }
  std::fs::remove_file(site.web.page()).unwrap();
  let (status, _) = site.ask("/", BROWSER).await;
  assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

// sends bytes that no library would send, and reads all that comes back
async fn raw(address: &str, request: &str) -> String {
  let mut stream = TcpStream::connect(address).await.unwrap();
  let _ = stream.write_all(request.as_bytes()).await; // it may hang up early
  let mut answer = Vec::new();
  let _ = stream.read_to_end(&mut answer).await;
  String::from_utf8_lossy(&answer).into_owned()
}

#[tokio::test]
async fn nothing_of_a_request_comes_back() {
  let site = Site::without_database().await;
  let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
  let address = listener.local_addr().unwrap().to_string();
  tokio::spawn(serve(
    listener,
    routes(Arc::clone(&site.pages)),
    Limits::default(),
  ));
  let long = "xyzzy/".repeat(8000);
  let mut good = 0;
  for (path, host, more) in [
    ("/xyzzy", "soroscan.io", ""),
    ("/%78yzzy%3Cscript%3Exyzzy", "soroscan.io", ""),
    ("/account/xyzzy%22%3E%E2%80%AE", "soroscan.io", ""),
    ("/tx/xyzzy%ff%00%zz", "soroscan.io", ""),
    ("/project/xyzzy", "soroscan.io", ""),
    ("/preview/xyzzy.png", "soroscan.io", ""),
    ("/asset/THIRTEENxyzzy", "soroscan.io", ""),
    ("/?q=xyzzy&tab=xyzzy&network=xyzzy", "soroscan.io", ""),
    ("/projects?tab=xyzzy", "soroscan.io", ""),
    ("/", "xyzzy.example", ""),
    ("/", "testnet.xyzzy.example\"><xyzzy", ""),
    (
      "/",
      "",
      "User-Agent: Twitterbot xyzzy\r\nCookie: xyzzy=1\r\nX-Forwarded-Host: xyzzy\r\nReferer: xyzzy\r\n",
    ),
    (long.as_str(), "soroscan.io", ""),
    ("/<script>xyzzy</script>", "soroscan.io", ""),
    ("//xyzzy.example/..", "soroscan.io", ""),
    ("http://xyzzy.example/xyzzy", "soroscan.io", ""),
    ("/\u{202e}xyzzy", "soroscan.io", ""),
  ] {
    let path = if path.starts_with("xyzzy") {
      format!("/{path}")
    } else {
      path.to_owned()
    };
    let request = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{more}Connection: close\r\n\r\n");
    let answer = raw(&address, &request).await;
    assert!(!answer.contains("xyzzy"), "{path:.60} {host}");
    good += usize::from(answer.starts_with("HTTP/1.1 200 OK"));
  }
  assert!(good >= 12, "{good}");
}

#[tokio::test]
async fn a_page_is_only_for_reading() {
  let site = Site::without_database().await;
  let send = |method: &str| {
    let request = Request::builder().method(method).uri("/projects");
    let request = request.body(Body::from("body")).unwrap();
    routes(Arc::clone(&site.pages)).oneshot(request)
  };
  let head = send("HEAD").await.unwrap();
  assert_eq!(head.status(), StatusCode::OK);
  assert_eq!(head.headers()[CONTENT_TYPE], "text/html; charset=utf-8");
  assert!(to_bytes(head.into_body(), 9).await.unwrap().is_empty());
  for method in ["POST", "PUT", "DELETE", "OPTIONS"] {
    let answer = send(method).await.unwrap();
    assert_eq!(answer.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(answer.headers()[ALLOW], "GET,HEAD");
  }
}
