use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::header::{
  ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::from_fn;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use deadpool_postgres::Pool;
use jiff::Timestamp;
use serde::Serialize;
use serde_json::{Value, json};
use stellar_strkey::Contract;

use crate::activity::{Activities, Activity, Called, Period, counts};
use crate::api::calls::{Failure, page_of, stored_page};
use crate::api::history::{History, in_time, unanswered};
use crate::error::Error;
use crate::history::reader::SingleLedgers;
use crate::history::rows::Position;
use crate::icons::{Icons, Web};
use crate::query::{Cursor, Filter, freshness, ledger_stats};

mod calls;
mod figures;
pub mod history;
mod post_quantum;
pub mod transaction;
pub mod transfers;

const DEFAULT_LIMIT: usize = 20;
const MAX_LIMIT: usize = 50;
const RANKED: usize = 20;
const MAX_CONTRACTS: usize = 100;
const WRONG_CURSOR: &str = "malformed cursor";

struct App<W> {
  pool: Pool,
  icons: Icons<W>,
  activities: Activities,
  history: Option<Arc<History<SingleLedgers>>>,
}

/// With a history, calls up to its last ledger come from there, and it has
/// paths of its own.
pub fn routes<W: Web + 'static>(
  pool: Pool,
  icons: Icons<W>,
  history: Option<Arc<History<SingleLedgers>>>,
) -> Router {
  let mut calls = Router::new()
    .route(
      "/contracts/{id}/transactions",
      get(contract_transactions::<W>),
    )
    .route("/ledgers/{sequence}/soroban", get(ledger_soroban::<W>));
  let mut own = Router::new();
  if let Some(history) = &history {
    calls = calls.layer(from_fn(in_time));
    own = history::routes(Arc::clone(history));
  }
  own = own.merge(post_quantum::routes(pool.clone()));
  own = own.merge(figures::routes(pool.clone()));
  Router::new()
    .route("/contracts/activity", get(contract_activity::<W>))
    .route("/contracts/busiest", get(busiest_contracts::<W>))
    .route("/contracts/counts", get(contract_counts::<W>))
    .route("/status", get(status::<W>))
    .route("/assets/{code}/{issuer}/icon", get(asset_icon::<W>))
    .route("/assets/{code}/{issuer}/meta", get(asset_meta::<W>))
    .route("/assets/icons", get(cached_icons::<W>))
    .merge(calls)
    .with_state(Arc::new(App {
      pool,
      icons,
      activities: Activities::default(),
      history,
    }))
    .merge(own)
}

fn reply(status: StatusCode, body: &impl Serialize) -> Response {
  match serde_json::to_vec(body) {
    Ok(body) => {
      let headers = [
        (CONTENT_TYPE, "application/json"),
        (ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
      ];
      (status, headers, body).into_response()
    }
    Err(error) => {
      eprintln!("api: encode response: {error}");
      StatusCode::INTERNAL_SERVER_ERROR.into_response()
    }
  }
}

fn refuse(status: StatusCode, message: &str) -> Response {
  reply(status, &json!({"error": message}))
}

fn failed(what: &str, error: &Error) -> Response {
  eprintln!("api: {what}: {error}");
  if let Error::Forgotten(_) = error {
    return refuse(StatusCode::SERVICE_UNAVAILABLE, "the history is not open");
  }
  if let Error::TooLate = error {
    return refuse(StatusCode::SERVICE_UNAVAILABLE, "no answer in time");
  }
  refuse(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
}

fn cached(mut response: Response, value: &'static str) -> Response {
  let value = HeaderValue::from_static(value);
  response.headers_mut().insert(CACHE_CONTROL, value);
  response
}

async fn status<W: Web>(State(app): State<Arc<App<W>>>) -> Response {
  match freshness(&app.pool).await {
    Ok(Some(fresh)) => {
      let behind = Timestamp::now().duration_since(fresh.closed_at);
      let body = json!({
        "last_ledger": fresh.last_ledger,
        "last_closed_at": fresh.closed_at,
        "behind_seconds": behind.as_secs(),
      });
      reply(StatusCode::OK, &body)
    }
    Ok(None) => refuse(StatusCode::SERVICE_UNAVAILABLE, "nothing indexed yet"),
    Err(error) => failed("status", &error),
  }
}

// a string, because stroop amounts are 64-bit and javascript numbers are not
#[derive(Serialize)]
struct CallOut {
  tx_hash: String,
  ledger: u32,
  closed_at: Timestamp,
  function: String,
  args: Value,
  fee_charged: String,
}

#[derive(Default, Serialize)]
struct PageOut {
  transactions: Vec<CallOut>,
  #[serde(skip_serializing_if = "Option::is_none")]
  next_cursor: Option<String>,
}

/// Where the page before ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mark {
  Database(Cursor),
  History(Position),
}

struct Request {
  contract: [u8; 32],
  limit: usize,
  filter: Filter,
  mark: Option<Mark>,
}

async fn contract_transactions<W: Web>(
  State(app): State<Arc<App<W>>>,
  Path(id): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let request = match parse_request(&id, &params) {
    Ok(request) => request,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let page = match (&app.history, request.mark) {
    (Some(history), _) => page_of(&app.pool, history, &request).await,
    (None, None) => stored_page(&app.pool, &request, None, &request.filter).await,
    (None, Some(Mark::Database(cursor))) => {
      stored_page(&app.pool, &request, Some(cursor), &request.filter).await
    }
    (None, Some(Mark::History(_))) => return refuse(StatusCode::BAD_REQUEST, WRONG_CURSOR),
  };
  match page {
    Ok(page) => reply(StatusCode::OK, &page),
    Err(Failure::Database(error)) => failed(&format!("transactions {id}"), &error),
    Err(Failure::History(reason)) => unanswered(&format!("transactions {id}"), &reason),
  }
}

fn parse_request(
  id: &str,
  params: &HashMap<String, String>,
) -> std::result::Result<Request, &'static str> {
  let param = |name: &str| given(params, name);
  let contract = Contract::from_string(id)
    .map_err(|_| "invalid contract address")?
    .0;
  let limit = parse_limit(params)?;
  let function = param("function").cloned();
  if function.as_deref().is_some_and(|name| !is_function(name)) {
    return Err("malformed function name");
  }
  let from = param("from").map(|raw| parse_time(raw)).transpose();
  let filter = Filter {
    function,
    from: from.map_err(|()| "from must be an RFC 3339 timestamp")?,
    to: parse_to(params)?,
    after: None,
  };
  if let (Some(from), Some(to)) = (filter.from, filter.to)
    && to < from
  {
    return Err("to must not be before from");
  }
  let mark = match param("cursor") {
    None => None,
    Some(raw) => Some(parse_mark(raw).ok_or(WRONG_CURSOR)?),
  };
  if matches!(mark, Some(Mark::Database(Cursor::Scan(_)))) && filter.function.is_none() {
    return Err(WRONG_CURSOR);
  }
  Ok(Request {
    contract,
    limit,
    filter,
    mark,
  })
}

// an empty value is the same as none
fn given<'a>(params: &'a HashMap<String, String>, name: &str) -> Option<&'a String> {
  params.get(name).filter(|value| !value.is_empty())
}

fn parse_limit(params: &HashMap<String, String>) -> std::result::Result<usize, &'static str> {
  let Some(raw) = given(params, "limit") else {
    return Ok(DEFAULT_LIMIT);
  };
  let limit = raw.parse().ok();
  let limit = limit.filter(|limit| (1..=MAX_LIMIT).contains(limit));
  limit.ok_or("limit must be between 1 and 50")
}

fn is_function(name: &str) -> bool {
  name.len() <= 64
    && !name.starts_with(|first: char| first.is_ascii_digit())
    && name
      .bytes()
      .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn parse_to(
  params: &HashMap<String, String>,
) -> std::result::Result<Option<Timestamp>, &'static str> {
  let to = given(params, "to").map(|raw| parse_time(raw)).transpose();
  to.map_err(|()| "to must be an RFC 3339 timestamp")
}

// the parser also takes a time zone name in brackets, which RFC 3339 has not
fn parse_time(raw: &str) -> std::result::Result<Timestamp, ()> {
  if raw.contains('[') {
    return Err(());
  }
  raw.parse().map_err(|_| ())
}

fn parse_mark(raw: &str) -> Option<Mark> {
  let position = parse_position(raw).map(Mark::History);
  position.or_else(|| parse_cursor(raw).map(Mark::Database))
}

// "ledger-place"
fn parse_position(raw: &str) -> Option<Position> {
  let (ledger, place) = raw.split_once('-')?;
  let is_place = (1..=10).contains(&place.len()) && place.bytes().all(|byte| byte.is_ascii_digit());
  Some(Position {
    ledger: parse_ledger(ledger)?,
    place: place.parse().ok().filter(|_| is_place)?,
  })
}

// "ledger-hash" names the last row of the page before; a bare ledger means
// "below this ledger"; "scan-ledger" resumes a search that ran out of budget
fn parse_cursor(raw: &str) -> Option<Cursor> {
  if let Some(ledger) = raw.strip_prefix("scan-") {
    return Some(Cursor::Scan(parse_ledger(ledger)?));
  }
  let Some((ledger, hash)) = raw.split_once('-') else {
    let ledger = parse_ledger(raw)?;
    let tx_hash = [0; 32]; // sorts below every row of the ledger
    return Some(Cursor::After { ledger, tx_hash });
  };
  Some(Cursor::After {
    ledger: parse_ledger(ledger)?,
    tx_hash: parse_hash(hash)?,
  })
}

fn parse_ledger(raw: &str) -> Option<u32> {
  if raw.is_empty() || raw.len() > 10 || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
    return None;
  }
  raw.parse().ok().filter(|ledger| *ledger > 0)
}

pub(crate) fn parse_hash(raw: &str) -> Option<[u8; 32]> {
  let mut out = [0; 32];
  let digits = raw.as_bytes();
  if digits.len() != 64 {
    return None;
  }
  for (byte, pair) in out.iter_mut().zip(digits.as_chunks::<2>().0) {
    let pair = std::str::from_utf8(pair).ok()?;
    if !pair
      .bytes()
      .all(|digit| matches!(digit, b'0'..=b'9' | b'a'..=b'f'))
    {
      return None;
    }
    *byte = u8::from_str_radix(pair, 16).ok()?;
  }
  Some(out)
}

async fn contract_activity<W: Web>(
  State(app): State<Arc<App<W>>>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let period = match parse_period(&params) {
    Ok(period) => period,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  match app.activities.of(&app.pool, period).await {
    Ok(Some(activity)) => counted(&*activity),
    Ok(None) => refuse(StatusCode::SERVICE_UNAVAILABLE, "nothing indexed yet"),
    Err(error) => failed(&format!("activity {period:?}"), &error),
  }
}

fn parse_period(params: &HashMap<String, String>) -> std::result::Result<Period, &'static str> {
  Period::named(given(params, "period").map_or("day", String::as_str))
    .ok_or("period must be day, week, month or year")
}

async fn contract_counts<W: Web>(
  State(app): State<Arc<App<W>>>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let (period, contracts) = match parse_counts(&params) {
    Ok(request) => request,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  match counts(&app.pool, period, &contracts).await {
    Ok(Some(counts)) => counted(&counts),
    Ok(None) => refuse(StatusCode::SERVICE_UNAVAILABLE, "nothing indexed yet"),
    Err(error) => failed(&format!("counts {period:?}"), &error),
  }
}

fn parse_counts(
  params: &HashMap<String, String>,
) -> std::result::Result<(Period, Vec<[u8; 32]>), &'static str> {
  Ok((parse_period(params)?, parse_contracts(params)?))
}

fn parse_contracts(
  params: &HashMap<String, String>,
) -> std::result::Result<Vec<[u8; 32]>, &'static str> {
  let listed = params.get("contracts").map_or("", String::as_str);
  let contracts: Option<Vec<[u8; 32]>> = listed
    .split(',')
    .map(|id| Some(Contract::from_string(id).ok()?.0))
    .collect();
  let allowed = |contracts: &Vec<_>| {
    let different: HashSet<&[u8; 32]> = contracts.iter().collect();
    contracts.len() <= MAX_CONTRACTS && different.len() == contracts.len()
  };
  contracts
    .filter(allowed)
    .ok_or("contracts must be 1 to 100 contract addresses, separated by commas, each one once")
}

async fn busiest_contracts<W: Web>(State(app): State<Arc<App<W>>>) -> Response {
  match app.activities.of(&app.pool, Period::Day).await {
    Ok(Some(day)) => counted(&ranking(&day)),
    Ok(None) => refuse(StatusCode::SERVICE_UNAVAILABLE, "nothing indexed yet"),
    Err(error) => failed("busiest contracts", &error),
  }
}

fn counted(body: &impl Serialize) -> Response {
  cached(reply(StatusCode::OK, body), "public, max-age=60")
}

fn ranking(day: &Activity) -> Value {
  let busy = |called: &Called| json!({"contract": called.contract, "calls": called.calls, "function": called.function});
  let contracts: Vec<Value> = day.busiest.iter().take(RANKED).map(busy).collect();
  json!({"from": day.from, "to": day.to, "calls": day.calls, "contracts": contracts})
}

async fn ledger_soroban<W: Web>(
  State(app): State<Arc<App<W>>>,
  Path(sequence): Path<String>,
) -> Response {
  let Some(sequence) = parse_ledger(&sequence) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid ledger sequence");
  };
  if let Some(history) = &app.history {
    match history.count_calls(sequence).await {
      Ok(Some(counts)) => {
        let body = json!({
          "invocations": counts.calls,
          "contracts": counts.contracts,
          "functions": counts.functions,
          "indexed": true,
        });
        return reply(StatusCode::OK, &body);
      }
      Ok(None) => {} // later than the last ledger of the history
      Err(reason) => return unanswered(&format!("ledger {sequence}"), &reason),
    }
  }
  match ledger_stats(&app.pool, sequence).await {
    Ok(stats) => {
      let body = json!({
        "invocations": stats.invocations,
        "contracts": stats.contracts,
        "functions": stats.functions,
        "indexed": stats.indexed,
      });
      reply(StatusCode::OK, &body)
    }
    Err(error) => failed(&format!("ledger {sequence}"), &error),
  }
}

fn is_asset(code: &str, issuer: &str) -> bool {
  let code_ok =
    (1..=12).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_alphanumeric());
  let issuer_ok = issuer.len() == 56
    && issuer.starts_with('G')
    && issuer
      .bytes()
      .all(|byte| byte.is_ascii_uppercase() || (b'2'..=b'7').contains(&byte));
  code_ok && issuer_ok
}

async fn asset_icon<W: Web>(
  State(app): State<Arc<App<W>>>,
  Path((code, issuer)): Path<(String, String)>,
) -> Response {
  if !is_asset(&code, &issuer) {
    return refuse(StatusCode::BAD_REQUEST, "invalid asset");
  }
  match app.icons.image(&code, &issuer).await {
    Ok(Some(image)) => {
      let headers = [
        (CONTENT_TYPE, image.content_type),
        (CACHE_CONTROL, "public, max-age=86400"),
        (ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        (X_CONTENT_TYPE_OPTIONS, "nosniff"),
      ];
      (headers, image.body).into_response()
    }
    Ok(None) => cached(
      refuse(StatusCode::NOT_FOUND, "no icon for this asset"),
      "public, max-age=3600",
    ),
    Err(error) => failed(&format!("asset icon {code}-{issuer}"), &error),
  }
}

async fn asset_meta<W: Web>(
  State(app): State<Arc<App<W>>>,
  Path((code, issuer)): Path<(String, String)>,
) -> Response {
  if !is_asset(&code, &issuer) {
    return refuse(StatusCode::BAD_REQUEST, "invalid asset");
  }
  let response = match app.icons.meta(&code, &issuer).await {
    Ok(Some(meta)) => reply(StatusCode::OK, &meta),
    Ok(None) => refuse(StatusCode::NOT_FOUND, "no meta for this asset"),
    Err(error) => return failed(&format!("asset meta {code}-{issuer}"), &error),
  };
  cached(response, "public, max-age=3600")
}

async fn cached_icons<W: Web>(State(app): State<Arc<App<W>>>) -> Response {
  reply(StatusCode::OK, &json!({"icons": app.icons.cached()}))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::reader::Lake;
  use crate::history::sample::{some_ledgers, store};
  use crate::icons::fake::{FakeWeb, ISSUER, icons};
  use crate::store::connect;
  use axum::body::{Body, to_bytes};
  use axum::http::Request;
  use std::io::{Read, Write};
  use std::net::{TcpListener, TcpStream};
  use std::time::Duration;
  use tokio::task::spawn_blocking;
  use tokio::time::Instant;
  use tower::ServiceExt;

  const CONTRACT: &str = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";

  fn refusal(id: &str, params: &[(&str, &str)]) -> Option<&'static str> {
    let params = params
      .iter()
      .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
      .collect();
    parse_request(id, &params).err()
  }

  #[test]
  fn accepts_what_the_site_sends() {
    let hash = "ab".repeat(32);
    let cursor = format!("66181077-{hash}");
    for params in [
      vec![],
      vec![("limit", "50"), ("cursor", cursor.as_str())],
      vec![("cursor", "66181077")],
      vec![("cursor", "66181077-0")],
      vec![("function", "transfer"), ("cursor", "scan-66181077")],
      vec![
        ("from", "2026-12-01T00:00:00Z"),
        ("to", "2026-12-02T00:00:00.000Z"),
      ],
      vec![("limit", ""), ("function", "")],
    ] {
      assert_eq!(refusal(CONTRACT, &params), None, "{params:?}");
    }
  }

  #[test]
  fn refuses_malformed_requests() {
    let upper = format!("5-{}", "AB".repeat(32));
    for (params, message) in [
      (vec![("limit", "0")], "limit must be between 1 and 50"),
      (vec![("limit", "51")], "limit must be between 1 and 50"),
      (vec![("function", "1a")], "malformed function name"),
      (vec![("function", "a-b")], "malformed function name"),
      (
        vec![("from", "yesterday")],
        "from must be an RFC 3339 timestamp",
      ),
      (
        vec![
          ("from", "2026-12-02T00:00:00Z"),
          ("to", "2026-12-01T00:00:00Z"),
        ],
        "to must not be before from",
      ),
      (vec![("cursor", "0")], "malformed cursor"),
      (vec![("cursor", "4294967296")], "malformed cursor"),
      (vec![("cursor", "+5")], "malformed cursor"),
      (vec![("cursor", "5-ab")], "malformed cursor"),
      (vec![("cursor", "5-")], "malformed cursor"),
      (vec![("cursor", "5-+1")], "malformed cursor"),
      (vec![("cursor", "5-4294967296")], "malformed cursor"),
      (vec![("cursor", upper.as_str())], "malformed cursor"),
      (vec![("cursor", "scan-5")], "malformed cursor"),
    ] {
      assert_eq!(refusal(CONTRACT, &params), Some(message), "{params:?}");
    }
    assert_eq!(refusal("CABC", &[]), Some("invalid contract address"));
  }

  fn no_ledgers() -> SingleLedgers {
    SingleLedgers::new(Lake::Folder("no lake".into())).unwrap()
  }

  async fn answer(web: FakeWeb, path: &str) -> (StatusCode, [String; 3], Vec<u8>) {
    let pool = connect("postgres://nobody@localhost/none").unwrap(); // connects on first use only
    let request = Request::get(path).body(Body::empty()).unwrap();
    let routes = routes(pool, icons(web), None);
    let response = routes.oneshot(request).await.unwrap();
    let headers = [CONTENT_TYPE, CACHE_CONTROL, ACCESS_CONTROL_ALLOW_ORIGIN].map(|name| {
      let value = response.headers().get(name);
      value.map_or(String::new(), |value| value.to_str().unwrap().to_owned())
    });
    let status = response.status();
    let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    (status, headers, body.to_vec())
  }

  #[tokio::test]
  async fn a_place_in_a_ledger_is_a_cursor_only_with_a_history() {
    let calls = format!("/contracts/{CONTRACT}/transactions?cursor=66181077-12");
    let (status, _, body) = answer(FakeWeb::default(), &calls).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, br#"{"error":"malformed cursor"}"#);

    let history = Arc::new(History::new("no index".into(), no_ledgers()));
    let pool = connect("postgres://nobody@localhost/none").unwrap();
    let routes = routes(pool, icons(FakeWeb::default()), Some(history));
    for path in [calls.as_str(), "/ledgers/66181077/soroban"] {
      let request = Request::get(path).body(Body::empty()).unwrap();
      let response = routes.clone().oneshot(request).await.unwrap();
      assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
      let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
      assert_eq!(
        body,
        br#"{"error":"the history is not open yet"}"#.as_slice()
      );
    }
  }

  // lets somebody in, and never answers the first question
  fn silent(listener: &TcpListener) -> TcpStream {
    let (mut client, _) = listener.accept().unwrap();
    let mut asked = [0; 1024];
    assert!(client.read(&mut asked).unwrap() > 0);
    let welcome = b"R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I";
    client.write_all(welcome).unwrap();
    assert!(client.read(&mut asked).unwrap() > 0);
    client
  }

  #[tokio::test(start_paused = true)]
  async fn with_a_history_a_silent_database_is_no_reason_to_wait_for_long() {
    let folder = Folder::create();
    store(folder.path(), &[&some_ledgers()], false);
    let history = History::new(folder.path().to_owned(), no_ledgers());
    history.current.renew().await.unwrap();

    let listener = Arc::new(TcpListener::bind("127.0.0.1:0").unwrap());
    let address = listener.local_addr().unwrap();
    let pool = connect(&format!("postgres://nobody@{address}/none")).unwrap();
    let routes = routes(pool, icons(FakeWeb::default()), Some(Arc::new(history)));
    let calls = format!("/contracts/{CONTRACT}/transactions");
    for path in [calls.as_str(), "/ledgers/66181077/soroban"] {
      let listener = Arc::clone(&listener);
      let database = spawn_blocking(move || silent(&listener));
      let request = Request::get(path).body(Body::empty()).unwrap();
      let start = Instant::now();
      let response = routes.clone().oneshot(request).await.unwrap();
      assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
      assert_eq!(start.elapsed(), Duration::from_secs(25), "{path}");
      drop(database.await.unwrap());
    }
  }

  #[tokio::test]
  async fn serves_icons_with_the_right_lifetime() {
    let path = format!("/assets/AQUA/{ISSUER}/icon");
    let (status, headers, body) = answer(FakeWeb::default(), &path).await;
    assert_eq!((status, body), (StatusCode::OK, FakeWeb::default().image));
    assert_eq!(headers, ["image/png", "public, max-age=86400", "*"]);

    let missing = FakeWeb {
      toml: "",
      ..FakeWeb::default()
    };
    let (status, headers, _) = answer(missing, &path).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(headers, ["application/json", "public, max-age=3600", "*"]);

    let limited = FakeWeb {
      horizon_status: 429,
      ..FakeWeb::default()
    };
    let (status, headers, _) = answer(limited, &path).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(headers[1], "", "a passing failure must not be cached");
  }

  #[tokio::test]
  async fn serves_what_the_issuer_says() {
    let path = format!("/assets/AQUA/{ISSUER}/meta");
    let (status, headers, body) = answer(FakeWeb::default(), &path).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers, ["application/json", "public, max-age=3600", "*"]);
    let body = String::from_utf8(body).unwrap();
    assert!(body.contains(r#""name":"Aquarius""#), "{body}");

    let nameless = FakeWeb {
      home_domain: "",
      ..FakeWeb::default()
    };
    assert_eq!(answer(nameless, &path).await.0, StatusCode::NOT_FOUND);
  }

  #[tokio::test]
  async fn refuses_what_is_not_an_asset() {
    for path in [
      format!("/assets/not-a-code!/{ISSUER}/icon"),
      "/assets/AQUA/not-an-issuer/meta".to_owned(),
    ] {
      let (status, _, _) = answer(FakeWeb::default(), &path).await;
      assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
    }
  }

  #[tokio::test]
  async fn refuses_all_but_1_to_100_different_contracts() {
    let ids: Vec<String> = (0..=100_u8)
      .map(|byte| format!("{}", Contract([byte; 32])))
      .collect();
    let hundred = HashMap::from([("contracts".to_owned(), ids[1..].join(","))]);
    let (period, contracts) = parse_counts(&hundred).unwrap();
    assert_eq!((period, contracts.len()), (Period::Day, 100));

    for query in [
      String::new(),
      "contracts=".to_owned(),
      format!("contracts={CONTRACT},"),
      format!("contracts={CONTRACT},{},{CONTRACT}", ids[0]),
      format!("contracts={CONTRACT}%20"),
      format!("contracts={}", CONTRACT.to_lowercase()),
      format!("contracts={}", &CONTRACT[1..]),
      format!("contracts={ISSUER}"),
      format!("contracts={}", ids.join(",")),
      format!("contracts={CONTRACT}&period=hour"),
    ] {
      let path = format!("/contracts/counts?{query}");
      let (status, headers, body) = answer(FakeWeb::default(), &path).await;
      assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
      assert_eq!(headers, ["application/json", "", "*"]);
      assert!(body.starts_with(br#"{"error":"#));
    }
  }
}
