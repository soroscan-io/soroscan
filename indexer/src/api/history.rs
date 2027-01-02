use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{Path, Query, Request, State};
use axum::http::StatusCode;
use axum::middleware::{Next, from_fn};
use axum::response::Response;
use axum::routing::get;
use jiff::Timestamp;
use serde::Serialize;
use stellar_strkey::{Contract, Strkey, ed25519};
use tokio::time::timeout;

use crate::api::{given, parse_hash, parse_limit, parse_position, parse_to, refuse, reply};
use crate::args::hex;
use crate::error::Result;
use crate::extract::moment;
use crate::history::current::{Current, Unanswered};
use crate::history::index::{CallCounts, Index, Listed, Subject};
use crate::history::life_index::LifeCounts;
use crate::history::life_lines::{Columns, program_name};
use crate::history::lives::StoredLives;
use crate::history::model::{self, Address, Amount, LifeEvent, LifeKind, Side};
use crate::history::reader::SingleLedgers;
use crate::history::rows::Position;
use crate::history::unkept::{Ledgers, Unkept};

pub(super) const LONGEST: Duration = Duration::from_secs(25);
const SEARCH: Duration = Duration::from_secs(2);

/// Every transaction up to a ledger that changes about once a day.
pub struct History<L> {
  pub current: Arc<Current>,
  pub(super) unkept: Unkept<L>,
  /// How long one page looks for a function that is rare in a busy contract.
  pub(super) search: Duration,
}

impl<L: Ledgers> History<L> {
  /// The index lies in the folder. `ledgers` has what it does not keep.
  pub fn new(folder: PathBuf, ledgers: L) -> Self {
    Self {
      current: Arc::new(Current::new(folder)),
      unkept: Unkept::new(ledgers),
      search: SEARCH,
    }
  }

  /// None for a ledger after the last one.
  pub(super) async fn count_calls(
    &self,
    ledger: u32,
  ) -> std::result::Result<Option<CallCounts>, Unanswered> {
    let index = self.current.index()?;
    if ledger > index.last_ledger() {
      return Ok(None);
    }
    let count = move |index: &Index| index.count_calls(ledger);
    self.current.read(&index, count).await.map(Some)
  }
}

type Served = State<Arc<History<SingleLedgers>>>;

pub(super) fn routes(history: Arc<History<SingleLedgers>>) -> Router {
  Router::new()
    .route("/transactions/{hash}/ledgers", get(ledgers_of_transaction))
    .route(
      "/accounts/{address}/transactions",
      get(account_transactions),
    )
    .route("/contracts/{id}/life", get(life_of_contract))
    .route("/codes/{sha256}/life", get(life_of_code))
    .layer(from_fn(in_time))
    .with_state(history)
}

/// Gives up on an answer that takes too long.
pub(super) async fn in_time(request: Request, next: Next) -> Response {
  let answer = timeout(LONGEST, next.run(request)).await;
  answer.unwrap_or_else(|_| refuse(StatusCode::SERVICE_UNAVAILABLE, "no answer in time"))
}

pub(super) fn unanswered(what: &str, reason: &Unanswered) -> Response {
  let text = match reason {
    Unanswered::NotOpen | Unanswered::Busy => reason.to_string(),
    Unanswered::Failed(error) => {
      eprintln!("api: {what}: {error}");
      "the history cannot be read".to_owned()
    }
  };
  refuse(StatusCode::SERVICE_UNAVAILABLE, &text)
}

/// Whoever asks has to know which ledgers the answer is about.
#[derive(Serialize)]
pub(super) struct Covered<T> {
  pub(super) first_ledger: u32,
  pub(super) last_ledger: u32,
  pub(super) last_closed_at: Timestamp,
  #[serde(flatten)]
  pub(super) answer: T,
}

async fn answer<T: Serialize + Send + 'static>(
  history: &History<SingleLedgers>,
  what: &str,
  read: impl FnOnce(&Index) -> Result<T> + Send + 'static,
) -> Response {
  let read = move |index: &Index| {
    Ok(Covered {
      first_ledger: index.first_ledger(),
      last_ledger: index.last_ledger(),
      last_closed_at: moment(index.last_close_time())?,
      answer: read(index)?,
    })
  };
  let answer = match history.current.index() {
    Ok(index) => history.current.read(&index, read).await,
    Err(reason) => Err(reason),
  };
  match answer {
    Ok(answer) => reply(StatusCode::OK, &answer),
    Err(reason) => unanswered(what, &reason),
  }
}

#[derive(Serialize)]
struct LedgersOut {
  ledgers: Vec<u32>,
}

async fn ledgers_of_transaction(State(history): Served, Path(hash): Path<String>) -> Response {
  let Some(wanted) = parse_hash(&hash) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid transaction hash");
  };
  let read = move |index: &Index| {
    let ledgers = index.ledgers(&wanted)?;
    Ok(LedgersOut { ledgers })
  };
  answer(&history, &format!("ledgers of {hash}"), read).await
}

/// Which part of a list somebody asked for.
struct Part {
  before: Position,
  limit: usize,
}

fn parse_part(params: &HashMap<String, String>) -> std::result::Result<Part, &'static str> {
  let before = given(params, "before");
  let before = before.map(|raw| parse_position(raw).ok_or("before must be LEDGER-PLACE"));
  Ok(Part {
    before: before.transpose()?.unwrap_or(Position::END),
    limit: parse_limit(params)?,
  })
}

/// The first ledger that closed after this time.
pub(super) fn first_after(index: &Index, time: Timestamp) -> Result<u32> {
  index.first_since(seconds(time).saturating_add(1)) // they close at whole seconds
}

pub(super) fn seconds(time: Timestamp) -> u64 {
  u64::try_from(time.as_second()).unwrap_or(0) // no ledger is older than 1970
}

#[derive(Serialize)]
struct RowOut {
  ledger: u32,
  place: u32,
  closed_at: Timestamp,
  succeeded: bool,
  kind: &'static str,
  operations: u32,
  source: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  other: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  sent: Option<SideOut>,
  #[serde(skip_serializing_if = "Option::is_none")]
  received: Option<SideOut>,
  #[serde(skip_serializing_if = "Option::is_none")]
  function: Option<String>,
}

#[derive(Serialize)]
struct SideOut {
  token: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  amount: Option<String>,
}

// names come from whoever sent the transaction and can be any bytes
pub(super) fn text(name: &[u8]) -> String {
  String::from_utf8_lossy(name).into_owned()
}

impl From<Side> for SideOut {
  fn from(side: Side) -> Self {
    Self {
      token: text(&side.token.name()),
      amount: match side.amount {
        Amount::Known(amount) => Some(amount.to_string()),
        Amount::Unknown | Amount::TooLarge => None,
      },
    }
  }
}

impl RowOut {
  fn new(index: &Index, listed: Listed) -> Result<Self> {
    let (position, row) = (listed.position, listed.row);
    Ok(Self {
      ledger: position.ledger,
      place: position.place,
      closed_at: moment(index.close_time(position.ledger)?)?,
      succeeded: row.succeeded,
      kind: row.kind.name(),
      operations: row.operations,
      source: row.source.to_string(),
      other: row.other.map(|other| other.to_string()),
      sent: row.sent.map(SideOut::from),
      received: row.received.map(SideOut::from),
      function: row.function.map(|name| text(&name)),
    })
  }
}

#[derive(Serialize)]
struct RowsOut {
  transactions: Vec<RowOut>,
  #[serde(skip_serializing_if = "Option::is_none")]
  next: Option<String>,
  /// The oldest row of all, on every page.
  #[serde(skip_serializing_if = "Option::is_none")]
  first: Option<RowOut>,
  left_out: u64,
}

impl RowsOut {
  fn read(index: &Index, address: &Address, part: &Part, to: Option<Timestamp>) -> Result<Self> {
    let subject = Subject::Account(*address);
    let end = match to {
      Some(to) => Position {
        ledger: first_after(index, to)?,
        place: 0,
      },
      None => Position::END,
    };
    let one_more = part.limit.saturating_add(1);
    let mut rows = index.page(&subject, part.before.min(end), one_more)?;
    let has_more = rows.len() > part.limit;
    rows.truncate(part.limit);
    let last = rows.last().filter(|_| has_more);
    let first = index.first(&subject)?;
    Ok(Self {
      next: last.map(|last| last.position.to_string()),
      first: first.map(|first| RowOut::new(index, first)).transpose()?,
      left_out: index.left_out(address)?,
      transactions: rows
        .into_iter()
        .map(|row| RowOut::new(index, row))
        .collect::<Result<_>>()?,
    })
  }
}

pub(super) fn parse_address(raw: &str) -> Option<Address> {
  match Strkey::from_string(raw).ok()? {
    Strkey::PublicKeyEd25519(ed25519::PublicKey(id)) => Some(Address::Account(id)),
    Strkey::Contract(Contract(id)) => Some(Address::Contract(id)),
    Strkey::PreAuthTx(_)
    | Strkey::HashX(_)
    | Strkey::MuxedAccountEd25519(_)
    | Strkey::MuxedContract(_)
    | Strkey::SignedPayloadEd25519(_)
    | Strkey::LiquidityPool(_)
    | Strkey::ClaimableBalance(_) => None,
  }
}

async fn account_transactions(
  State(history): Served,
  Path(raw): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let Some(address) = parse_address(&raw) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid address");
  };
  let asked = parse_part(&params).and_then(|part| Ok((part, parse_to(&params)?)));
  let (part, to) = match asked {
    Ok(asked) => asked,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let read = move |index: &Index| RowsOut::read(index, &address, &part, to);
  answer(&history, &format!("transactions of {raw}"), read).await
}

#[derive(Serialize)]
struct EventOut {
  ledger: u32,
  place: u32,
  closed_at: Timestamp,
  hash: String,
  what: &'static str,
  subject: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  code: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  before: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  until: Option<u32>,
  source: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  called: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  function: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  deployer: Option<String>,
}

impl EventOut {
  fn new(index: &Index, lives: &StoredLives, event: &LifeEvent) -> Result<Self> {
    let position = lives.position;
    let columns = Columns::of(event);
    let called = lives.called.as_ref();
    Ok(Self {
      ledger: position.ledger,
      place: position.place,
      closed_at: moment(index.close_time(position.ledger)?)?,
      hash: hex(&lives.hash),
      what: columns.what,
      subject: columns.subject,
      code: columns.code.map(|code| text(&program_name(code))),
      before: columns.before.map(|before| text(&program_name(before))),
      until: columns.until,
      source: lives.source.to_string(),
      called: called.map(|(contract, _)| Address::Contract(*contract).to_string()),
      function: called.map(|(_, function)| text(function)),
      deployer: columns.deployer.map(|deployer| deployer.to_string()),
    })
  }
}

#[derive(Serialize)]
struct LifeOut {
  #[serde(skip_serializing_if = "Option::is_none")]
  made: Option<EventOut>,
  counts: LifeCounts,
  events: Vec<EventOut>,
  #[serde(skip_serializing_if = "Option::is_none")]
  next: Option<String>,
}

impl LifeOut {
  fn read(
    index: &Index,
    subject: &model::Subject,
    part: &Part,
    what: Option<LifeKind>,
  ) -> Result<Self> {
    let made = match index.lives().origin(subject)? {
      Some(lives) => events_of(index, &lives)?.pop(),
      None => None,
    };
    let page = index.lives().page(subject, what, part.before, part.limit)?;
    let last = page.lives.last().filter(|_| page.has_more);
    let mut events = Vec::new();
    for lives in &page.lives {
      events.extend(events_of(index, lives)?);
    }
    Ok(Self {
      made,
      counts: index.lives().counts(subject),
      next: last.map(|last| last.position.to_string()),
      events,
    })
  }
}

// the last one of a transaction is the newest
fn events_of(index: &Index, lives: &StoredLives) -> Result<Vec<EventOut>> {
  let events = lives.events.iter().rev();
  let events = events.map(|event| EventOut::new(index, lives, event));
  events.collect()
}

fn parse_what(
  params: &HashMap<String, String>,
) -> std::result::Result<Option<LifeKind>, &'static str> {
  let Some(name) = given(params, "what") else {
    return Ok(None);
  };
  let kind = LifeKind::named(name).map(Some);
  kind.ok_or("what must be uploaded, created, changed, restored or extended")
}

async fn life_of_contract(
  State(history): Served,
  Path(id): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let Ok(Contract(contract)) = Contract::from_string(&id) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid contract address");
  };
  life(&history, model::Subject::Contract(contract), &id, &params).await
}

async fn life_of_code(
  State(history): Served,
  Path(sha256): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let Some(code) = parse_hash(&sha256) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid code hash");
  };
  life(&history, model::Subject::Code(code), &sha256, &params).await
}

async fn life(
  history: &History<SingleLedgers>,
  subject: model::Subject,
  name: &str,
  params: &HashMap<String, String>,
) -> Response {
  let asked = parse_part(params).and_then(|part| Ok((part, parse_what(params)?)));
  let (part, what) = match asked {
    Ok(asked) => asked,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let read = move |index: &Index| LifeOut::read(index, &subject, &part, what);
  answer(history, &format!("life of {name}"), read).await
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::groups::merge_all;
  use crate::history::index::tests::with_a_row;
  use crate::history::ledger::LedgerFacts;
  use crate::history::model::{Listing, Token};
  use crate::history::reader::Lake;
  use crate::history::sample::{ledgers, parts, reopened, some_ledgers, store, with_failures};
  use crate::lake::fixture;
  use axum::body::{Body, to_bytes};
  use proptest::prelude::*;
  use serde_json::{Value, json};
  use std::ops::RangeInclusive;
  use tokio::runtime::Runtime;
  use tower::ServiceExt;

  fn in_folder(folder: PathBuf) -> History<SingleLedgers> {
    let no_lake = Lake::Folder(PathBuf::from("no lake"));
    History::new(folder, SingleLedgers::new(no_lake).unwrap())
  }

  async fn opened(folder: &Folder) -> History<SingleLedgers> {
    let history = in_folder(folder.path().to_owned());
    history.current.renew().await.unwrap();
    history
  }

  /// The routes with an index of a few ledgers.
  struct Site {
    routes: Router,
    folder: Folder,
  }

  impl Site {
    async fn of(ledgers: RangeInclusive<u32>) -> Self {
      let read = |sequence| LedgerFacts::read(sequence, &fixture(sequence)).unwrap();
      Self::with(&ledgers.map(read).collect::<Vec<_>>()).await
    }

    async fn with(ledgers: &[LedgerFacts]) -> Self {
      Self::of_parts(&[ledgers], false).await
    }

    async fn of_parts(parts: &[&[LedgerFacts]], merge: bool) -> Self {
      let folder = Folder::create();
      store(folder.path(), parts, false);
      if merge {
        merge_all(reopened(folder.path()), 700).unwrap();
      }
      let history = opened(&folder).await;
      Self {
        routes: routes(Arc::new(history)),
        folder,
      }
    }

    async fn ask(&self, path: &str) -> (StatusCode, Value) {
      let request = Request::get(path).body(Body::empty()).unwrap();
      let response = self.routes.clone().oneshot(request).await.unwrap();
      let status = response.status();
      let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
      (status, serde_json::from_slice(&body).unwrap())
    }

    /// Follows a list to its end as a client does. Gives its lines, and what
    /// every page says beside them.
    async fn walk(&self, path: &str, limit: usize, list: &str) -> (Vec<Value>, Value) {
      let (mut lines, mut beside) = (Vec::new(), None);
      let mut before: Option<Position> = None;
      loop {
        let mark = before.map(|before| before.to_string()).unwrap_or_default();
        let path = format!("{path}&limit={limit}&before={mark}");
        let (status, mut page) = self.ask(&path).await;
        assert_eq!(status, StatusCode::OK, "{path}: {page}");
        let fields = page.as_object_mut().unwrap();
        let next = fields.remove("next");
        let Some(Value::Array(more)) = fields.remove(list) else {
          panic!("{path}: {page}");
        };
        assert!(more.len() >= limit || next.is_none(), "{path}");
        assert!(!more.is_empty() || lines.is_empty(), "{path}");
        lines.extend(more);
        assert_eq!(*beside.get_or_insert(page.clone()), page, "{path}");
        let Some(next) = next else {
          return (lines, page);
        };
        let next = parse_position(next.as_str().unwrap()).unwrap();
        assert!(before.is_none_or(|before| next < before), "{path}");
        before = Some(next);
      }
    }
  }

  const ACCOUNT: &str = "GCA4HWW5Z42EJO5ZTIDIKK3Q2EETYJCXDNO3HKNNIXVMXKEN4NBXRT6E";
  const HASH: &str = "5d302ca69743a7a12ec1e5bfca62e17f12c25bacd0c7412efb72a20f8b233212";

  // after it was opened
  fn damage(site: &Site, name: &str) {
    let mut files = site.folder.files();
    files.retain(|path, _| path.ends_with(name));
    files.values_mut().for_each(|bytes| bytes.fill(0));
    site.folder.write(&files);
  }

  #[tokio::test]
  async fn a_transaction_is_found_by_its_hash_and_by_the_one_inside_a_fee_bump() {
    let site = Site::of(65_633_432..=65_633_434).await;
    for (hash, ledgers) in [
      (HASH, vec![65_633_433]),
      (
        "8273bb06718502fdd72062e12dbcbe52af95aadebc2d77196dc6b45e63e686cf",
        vec![65_633_434],
      ),
      (
        "51e7b1429b1756544944a9fc22e3317f596b45ce9544d04231596e83494730bb",
        vec![65_633_434],
      ),
      (&"0".repeat(64), vec![]),
    ] {
      let answer = site.ask(&format!("/transactions/{hash}/ledgers")).await;
      let wanted = json!({
        "first_ledger": 65_633_432,
        "last_ledger": 65_633_434,
        "last_closed_at": "2026-11-23T17:00:16Z",
        "ledgers": ledgers,
      });
      assert_eq!(answer, (StatusCode::OK, wanted), "{hash}");
    }
  }

  #[tokio::test]
  async fn the_transactions_of_an_account_come_in_pages() {
    let site = Site::of(65_633_432..=65_633_434).await;
    let path = format!("/accounts/{ACCOUNT}/transactions");
    let funder = "GAVNQYX4KL5W5URJ3TAVOK7CNZY2NCALRRAW2FAEJ3YIUEBFVMRHG5EK";
    let wanted = [
      json!({
        "ledger": 65_633_434, "place": 425, "closed_at": "2026-11-23T17:00:16Z",
        "succeeded": true, "kind": "account_merge", "operations": 1,
        "source": ACCOUNT, "other": funder,
        "sent": {"token": "XLM", "amount": "10098800"},
      }),
      json!({
        "ledger": 65_633_433, "place": 64, "closed_at": "2026-11-23T17:00:11Z",
        "succeeded": true, "kind": "payment", "operations": 1,
        "source": ACCOUNT, "other": "GAK4GQ6YUBUFI7ORWM4SWRAOMUCADBB66DOUH46OUNB2EGYQTGPUN45H",
        "sent": {"token": "XLM", "amount": "1000"},
      }),
      json!({
        "ledger": 65_633_432, "place": 498, "closed_at": "2026-11-23T17:00:06Z",
        "succeeded": true, "kind": "create_account", "operations": 1,
        "source": funder, "other": ACCOUNT,
        "sent": {"token": "XLM", "amount": "10100000"},
      }),
    ];
    let covered = |transactions: &[Value]| {
      json!({
        "first_ledger": 65_633_432, "last_ledger": 65_633_434,
        "last_closed_at": "2026-11-23T17:00:16Z",
        "transactions": transactions, "first": wanted[2], "left_out": 0,
      })
    };
    assert_eq!(site.ask(&path).await, (StatusCode::OK, covered(&wanted)));

    let mut first = covered(&wanted[..2]);
    first["next"] = json!("65633433-64");
    let answer = site.ask(&format!("{path}?limit=2&before=")).await;
    assert_eq!(answer, (StatusCode::OK, first));
    let second = site
      .ask(&format!("{path}?limit=2&before=65633433-64"))
      .await;
    assert_eq!(second, (StatusCode::OK, covered(&wanted[2..])));

    for (asked, rows) in [
      ("to=2026-11-23T17:00:17Z", &wanted[..]),
      ("to=2026-11-23T17:00:16Z", &wanted),
      ("to=2026-11-23T17:00:15.999999999Z", &wanted[1..]),
      ("to=2026-11-23T17:00:11.999Z", &wanted[1..]),
      ("to=2026-11-23T12:00:11-05:00", &wanted[1..]),
      ("to=2026-11-23T17:00:10Z", &wanted[2..]),
      ("to=2026-11-23T17:00:05.999Z", &[]),
      ("to=1969-12-31T23:59:59Z", &[]),
      ("to=9999-12-30T00:00:00Z", &wanted),
      ("to=", &wanted),
      // the earlier one of the two counts
      ("to=2026-11-23T17:00:11Z&before=65633434-425", &wanted[1..]),
      ("to=2026-11-23T17:00:11Z&before=65633433-64", &wanted[2..]),
      ("to=2026-11-23T17:00:06Z&before=65633433-64", &wanted[2..]),
      ("to=2026-11-23T17:00:16Z&before=65633432-498", &[]),
    ] {
      let answer = site.ask(&format!("{path}?{asked}")).await;
      assert_eq!(answer, (StatusCode::OK, covered(rows)), "{asked}");
    }
  }

  #[tokio::test]
  async fn somebody_without_a_transaction_has_no_first_one() {
    let site = Site::of(65_633_432..=65_633_434).await;
    let nobody = Address::Account([9; 32]);
    let wanted = json!({
      "first_ledger": 65_633_432, "last_ledger": 65_633_434,
      "last_closed_at": "2026-11-23T17:00:16Z",
      "transactions": [], "left_out": 0,
    });
    let answer = site.ask(&format!("/accounts/{nobody}/transactions")).await;
    assert_eq!(answer, (StatusCode::OK, wanted));
  }

  #[tokio::test]
  async fn transactions_without_a_row_are_counted() {
    let ledgers = with_failures(some_ledgers());
    let account = Address::Account([0; 32]);
    let transactions = ledgers.iter().flat_map(|ledger| &ledger.transactions);
    let failed = transactions.filter(|transaction| {
      transaction.row.source == account && transaction.listing == Listing::NewestOnly
    });
    let failed = failed.count();
    let site = Site::with(&ledgers).await;
    let path = format!("/accounts/{account}/transactions");
    assert_eq!(site.ask(&path).await.1["left_out"], json!(failed - 100));
  }

  #[tokio::test]
  async fn calls_are_counted_up_to_the_last_ledger() {
    let ledgers = some_ledgers();
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let history = opened(&folder).await;
    for ledger in &ledgers {
      let transactions = ledger.transactions.iter();
      let calls = transactions.filter(|transaction| transaction.called().is_some());
      let counts = history.count_calls(ledger.sequence).await.unwrap();
      assert_eq!(counts.unwrap().calls, calls.count());
    }
    let next = ledgers.last().unwrap().sequence + 1;
    assert_eq!(history.count_calls(next).await.unwrap(), None);
  }

  #[tokio::test]
  async fn a_row_leaves_out_what_does_not_apply() {
    let site = Site::of(65_633_432..=65_633_434).await;
    let account = "GCKRAXCXRN7JBFVPZTBHLE7ROPLNRMWV2J4TZKQCTIUICH7GCKGB523E";
    let path = format!("/accounts/{account}/transactions?limit=1&before=65633433-403");
    let (_, answer) = site.ask(&path).await;
    let usdc = "USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
    assert_eq!(
      answer["transactions"],
      json!([{
        "ledger": 65_633_433, "place": 402, "closed_at": "2026-11-23T17:00:11Z",
        "succeeded": true, "kind": "contract_call", "operations": 1,
        "source": account,
        "other": "CBUKYTAUPRPWZ76AENDIGCAYF2FUFKV37YZEPYJSYICMBPBPJBPKKZCR",
        "received": {"token": usdc, "amount": "1000000000"},
        "function": "withdraw",
      }])
    );

    let side = |amount| {
      SideOut::from(Side {
        token: Token::Native,
        amount,
      })
    };
    for amount in [Amount::Unknown, Amount::TooLarge] {
      let side = serde_json::to_value(side(amount)).unwrap();
      assert_eq!(side, json!({"token": "XLM"}));
    }
    assert_eq!(text(b"a\xff\xfeb"), "a\u{fffd}\u{fffd}b");
  }

  #[tokio::test]
  async fn a_life_says_how_it_began_and_what_happened_since() {
    let contract = "CADSMXX5LVL3CEPCGHSUHAVTAATVU6O43MAJIIWRA3I7GSV6WOQ63QYT";
    let created = json!({
      "ledger": 58_762_775, "place": 102, "closed_at": "2025-09-03T17:24:28Z",
      "hash": "40814c15a4c2b9bfea198f553b6ee5ea200b3bb1fefedf0cf515158f5d8c879c",
      "what": "created", "subject": contract,
      "code": "0a41411f7250a78da15d6cd6cf78086e19d98bc917dd0a51e03a34f5ab969781",
      "until": 60_836_374,
      "source": "GDHNGU2O43VCNDPAC4P4XLBUZ6WQ56CFIMNZT2K3QUFZI46JF3BFD7JM",
      "deployer": "GC2C7AWLS2FMFTQAHW3IBUB4ZXVP4E37XNLEF2IK7IVXBB6CMEPCSXFO",
    });
    let code = "24f1456544ebc25a598792c4f64113711ff78ad6d9bda95e057ed2ade7c23800";
    let uploaded = json!({
      "ledger": 53_761_201, "place": 186, "closed_at": "2024-10-02T12:19:10Z",
      "hash": "4085df964f8178d3c4bb986a88ae6ba28a5740689ea2688522b1da1b285ca4a9",
      "what": "uploaded", "subject": code, "until": 55_834_800,
      "source": "GCNPDMUMRXBFHMM7KSXU3KVYNM73EDHBFMDK4O33HPY7DA2LXZOZQRDB",
    });
    let upgraded = "CCQQ2ATUADS7PLK6ZSQUJHAIOSHO4BOU623APK2VVMD2VTPRQE2R4VNI";
    let changes = |change: Value| {
      let mut line = json!({
        "ledger": 63_493_989, "place": 179, "closed_at": "2026-07-15T22:27:45Z",
        "hash": "3b2583fd7b0d805ae507f8f43f008046f47888771e2d701babf5d7da56770867",
        "subject": upgraded,
        "source": "GAP56HWOJK26HCFBKYNY4YHV36ALAMCKSM335YNJTICZBYSXLZCVG3QJ",
        "called": upgraded, "function": "upgrade",
      });
      line
        .as_object_mut()
        .unwrap()
        .extend(change.as_object().unwrap().clone());
      line
    };
    let restored = changes(json!({"what": "restored", "until": 65_567_588}));
    let changed = changes(json!({
      "what": "changed",
      "code": "bfab576fb405952fdeb0c502e3f662668601f3b63111bcf034c240cea4b6240d",
      "before": "76d2ba826c1b5a7b6cc0aaebe058cc3ffc373c2171f90d63ebb7481a28f577bd",
    }));
    let counts = |happened: &[&str]| {
      let mut counts = json!({
        "uploaded": 0, "created": 0, "changed": 0, "restored": 0, "extended": 0,
      });
      for what in happened {
        counts[what] = json!(1);
      }
      counts
    };
    for (ledger, path, wanted) in [
      (
        58_762_775,
        format!("/contracts/{contract}/life"),
        json!({"made": created, "counts": counts(&["created"]), "events": [created]}),
      ),
      // how it began and how often each thing happened is said on every page
      (
        58_762_775,
        format!("/contracts/{contract}/life?before=58762775-102"),
        json!({"made": created, "counts": counts(&["created"]), "events": []}),
      ),
      (
        58_762_775,
        format!("/contracts/{contract}/life?what=extended"),
        json!({"made": created, "counts": counts(&["created"]), "events": []}),
      ),
      (
        53_761_201,
        format!("/codes/{code}/life?what=uploaded"),
        json!({"made": uploaded, "counts": counts(&["uploaded"]), "events": [uploaded]}),
      ),
      // these ledgers do not show how it began
      (
        63_493_989,
        format!("/contracts/{upgraded}/life?limit=1"),
        json!({"counts": counts(&["changed", "restored"]), "events": [restored, changed]}),
      ),
      (
        63_493_989,
        format!("/contracts/{upgraded}/life?limit=1&what=changed"),
        json!({"counts": counts(&["changed", "restored"]), "events": [changed]}),
      ),
      (
        63_493_989,
        format!("/contracts/{contract}/life?what="),
        json!({"counts": counts(&[]), "events": []}),
      ),
    ] {
      let site = Site::of(ledger..=ledger).await;
      let mut wanted = wanted;
      wanted["first_ledger"] = json!(ledger);
      wanted["last_ledger"] = json!(ledger);
      wanted["last_closed_at"] = match ledger {
        53_761_201 => json!("2024-10-02T12:19:10Z"),
        58_762_775 => json!("2025-09-03T17:24:28Z"),
        _ => json!("2026-07-15T22:27:45Z"),
      };
      assert_eq!(site.ask(&path).await, (StatusCode::OK, wanted), "{path}");
    }
  }

  #[tokio::test]
  async fn what_cannot_be_is_refused() {
    let site = Site::of(12..=13).await;
    let contract = Address::Contract([1; 32]).to_string();
    let muxed = "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUQ";
    for path in [
      format!("/transactions/{}/ledgers", &HASH[1..]),
      format!("/transactions/{}/ledgers", HASH.to_uppercase()),
      format!("/accounts/{}/transactions", ACCOUNT.to_lowercase()),
      format!("/accounts/{muxed}/transactions"),
      format!("/accounts/{ACCOUNT}/transactions?limit=0"),
      format!("/accounts/{ACCOUNT}/transactions?limit=51"),
      format!("/accounts/{ACCOUNT}/transactions?before=5"),
      format!("/accounts/{ACCOUNT}/transactions?before=0-1"),
      format!("/accounts/{ACCOUNT}/transactions?before=5-"),
      format!("/accounts/{ACCOUNT}/transactions?before=5-+1"),
      format!("/accounts/{ACCOUNT}/transactions?before=5-4294967296"),
      format!("/accounts/{ACCOUNT}/transactions?before=5-{HASH}"),
      format!("/contracts/{ACCOUNT}/life"),
      format!("/contracts/{contract}/life?limit=x"),
      format!("/contracts/{contract}/life?before=x-1"),
      format!("/codes/{contract}/life"),
      format!("/codes/{HASH}/life?limit=-1"),
    ] {
      let (status, body) = site.ask(&path).await;
      assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
      assert!(body["error"].is_string());
    }

    let rows = format!("/accounts/{ACCOUNT}/transactions");
    let life = format!("/contracts/{contract}/life");
    let time = "to must be an RFC 3339 timestamp";
    let what = "what must be uploaded, created, changed, restored or extended";
    for (path, message) in [
      (format!("{rows}?to=yesterday"), time),
      (format!("{rows}?to=2015-10-01"), time),
      (format!("{rows}?to=2015-10-01T00:00:00"), time),
      (format!("{rows}?to=2015-10-01T00:00:00Z[UTC]"), time),
      (format!("{life}?what=deleted"), what),
      (format!("{life}?what=Created"), what),
      (format!("{life}?what=created,changed"), what),
      (format!("/codes/{HASH}/life?what=upload"), what),
    ] {
      let answer = site.ask(&path).await;
      let wanted = (StatusCode::BAD_REQUEST, json!({"error": message}));
      assert_eq!(answer, wanted, "{path}");
    }
  }

  // close to the moment in which a ledger closes, or far from it
  fn date() -> impl Strategy<Value = Timestamp> {
    let around = prop::sample::select(vec![-1_000, -1, 0, 1, 999, 1_000, 7_000_000]);
    (-1i64..16, around).prop_map(|(ledger, around)| {
      let closed_at = 1_600_000_000_000 + ledger * 20_000_000;
      Timestamp::from_millisecond(closed_at + around).unwrap()
    })
  }

  fn position_of(line: &Value) -> Position {
    let number = |name| line[name].as_u64().unwrap().try_into().unwrap();
    Position {
      ledger: number("ledger"),
      place: number("place"),
    }
  }

  // what happened to a contract or code, the first thing first
  fn events_about(
    ledgers: &[LedgerFacts],
    wanted: &model::Subject,
  ) -> Vec<(Position, &'static str)> {
    let mut found = Vec::new();
    for ledger in ledgers {
      for (place, transaction) in (0..).zip(&ledger.transactions) {
        for event in &transaction.lives {
          let (word, subject) = match event {
            LifeEvent::Uploaded { code, .. } => ("uploaded", model::Subject::Code(*code)),
            LifeEvent::Created { contract, .. } => ("created", model::Subject::Contract(*contract)),
            LifeEvent::Changed { contract, .. } => ("changed", model::Subject::Contract(*contract)),
            LifeEvent::Restored { subject, .. } => ("restored", *subject),
            LifeEvent::Extended { subject, .. } => ("extended", *subject),
          };
          let ledger = ledger.sequence;
          if subject == *wanted {
            found.push((Position { ledger, place }, word));
          }
        }
      }
    }
    found
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]
    #[test]
    fn a_client_gets_every_row_up_to_a_date_once(
      ledgers in ledgers().prop_map(with_failures),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..5),
      merge in any::<bool>(),
      asked in prop::collection::vec((0u8..11, date(), 9usize..51), 20),
    ) {
      let parts = parts(&ledgers, &cuts);
      let runtime = Runtime::new().unwrap();
      let site = runtime.block_on(Site::of_parts(&parts, merge));
      let rows = with_a_row(&parts);
      let times: HashMap<u32, i64> = ledgers
        .iter()
        .map(|ledger| (ledger.sequence, ledger.close_time.try_into().unwrap()))
        .collect();
      for (number, to, limit) in asked {
        let account = Address::Account([number; 32]);
        let own = rows.iter().filter(|(_, row)| row.accounts.contains(&account));
        let own: Vec<Position> = own.map(|(position, _)| *position).collect();
        let mut wanted = own.clone();
        wanted.retain(|position| Timestamp::from_second(times[&position.ledger]).unwrap() <= to);

        let path = format!("/accounts/{account}/transactions?to={to}");
        let (found, beside) = runtime.block_on(site.walk(&path, limit, "transactions"));
        let found: Vec<Position> = found.iter().map(position_of).collect();
        prop_assert_eq!(found, wanted);
        prop_assert_eq!(beside.get("first").map(position_of), own.last().copied());
      }
    }

    #[test]
    fn a_client_gets_every_event_of_a_kind_once(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..5),
      merge in any::<bool>(),
      asked in prop::collection::vec((0u8..11, any::<bool>(), 0usize..6, 1usize..9), 40),
    ) {
      let runtime = Runtime::new().unwrap();
      let site = runtime.block_on(Site::of_parts(&parts(&ledgers, &cuts), merge));
      let words = ["uploaded", "created", "changed", "restored", "extended"];
      for (number, is_code, what, limit) in asked {
        let id = [number; 32];
        let (subject, path) = if is_code {
          (model::Subject::Code(id), format!("/codes/{}/life", hex(&id)))
        } else {
          (model::Subject::Contract(id), format!("/contracts/{}/life", Contract(id)))
        };
        let events = events_about(&ledgers, &subject);
        let what = words.get(what).copied().unwrap_or_default();
        let mut wanted = events.clone();
        wanted.retain(|(_, word)| what.is_empty() || *word == what);
        wanted.reverse();

        let path = format!("{path}?what={what}");
        let (found, beside) = runtime.block_on(site.walk(&path, limit, "events"));
        let found: Vec<(Position, &str)> = found
          .iter()
          .map(|event| (position_of(event), event["what"].as_str().unwrap()))
          .collect();
        prop_assert_eq!(found, wanted);
        let made = events.iter().find(|(_, word)| words[..2].contains(word));
        let made = made.map(|(position, _)| *position);
        prop_assert_eq!(beside.get("made").map(position_of), made);
        for word in words {
          let count = events.iter().filter(|(_, other)| *other == word).count();
          prop_assert_eq!(&beside["counts"][word], &json!(count));
        }
      }
    }
  }

  #[tokio::test]
  async fn without_a_readable_index_there_is_no_answer() {
    let site = Site::of(65_633_432..=65_633_434).await;
    let lives = format!("/codes/{HASH}/life");
    let rows = format!("/accounts/{ACCOUNT}/transactions");
    let ledgers = format!("/transactions/{HASH}/ledgers");
    let unreadable = json!({"error": "the history cannot be read"});
    for (file, path) in [("rows", &rows), ("hashes", &ledgers)] {
      assert_eq!(site.ask(path).await.0, StatusCode::OK);
      damage(&site, file);
      let answer = site.ask(path).await;
      assert_eq!(
        answer,
        (StatusCode::SERVICE_UNAVAILABLE, unreadable.clone())
      );
    }

    let history = in_folder(PathBuf::from("no index"));
    assert!(history.current.renew().await.is_err());
    let closed = Site {
      routes: routes(Arc::new(history)),
      folder: Folder::create(),
    };
    let not_open = json!({"error": "the history is not open yet"});
    for path in [rows, ledgers, lives] {
      let answer = closed.ask(&path).await;
      assert_eq!(answer, (StatusCode::SERVICE_UNAVAILABLE, not_open.clone()));
    }
  }

  #[tokio::test(start_paused = true)]
  async fn an_answer_comes_after_25_seconds_at_the_latest() {
    let slow = |seconds| {
      let work = move || async move {
        tokio::time::sleep(Duration::from_secs(seconds)).await;
        reply(StatusCode::OK, &json!({}))
      };
      Site {
        routes: Router::new().route("/", get(work)).layer(from_fn(in_time)),
        folder: Folder::create(),
      }
    };
    assert_eq!(slow(24).ask("/").await.0, StatusCode::OK);
    let start = tokio::time::Instant::now();
    assert_eq!(slow(26).ask("/").await.0, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(start.elapsed(), Duration::from_secs(25));
  }
}
