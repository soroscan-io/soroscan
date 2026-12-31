//! Eight weeks of made-up ledgers, in a database and in an index. What is
//! expected is worked out from the list of what happened in them.

#![allow(
  clippy::unwrap_used,
  clippy::panic,
  clippy::indexing_slicing,
  clippy::arithmetic_side_effects
)]

#[allow(dead_code)] // the rows it makes up are not needed here
mod stored;

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range as Ledgers;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use deadpool_postgres::Pool;
use jiff::Timestamp;
use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;
use serde_json::{Value, json};
use soroscan_indexer::api::history::History;
use soroscan_indexer::api::routes;
use soroscan_indexer::error::{Error, Result};
use soroscan_indexer::extract::{Call, LedgerCalls};
use soroscan_indexer::forget::forget;
use soroscan_indexer::history::chain::Link;
use soroscan_indexer::history::chunk::Chunk;
use soroscan_indexer::history::ledger::LedgerFacts;
use soroscan_indexer::history::manifest::Segment;
use soroscan_indexer::history::model::{
  Address, Amount, ContractUse, Kind, Listing, Row as Line, Side, Token, Transaction,
};
use soroscan_indexer::history::reader::{Lake, SingleLedgers};
use soroscan_indexer::history::room::Room;
use soroscan_indexer::history::store::Store as IndexStore;
use soroscan_indexer::history::sums::Sums;
use soroscan_indexer::icons::Icons;
use soroscan_indexer::remote::{CheckedLedger, Fetch};
use soroscan_indexer::run::{FIRST_CONTRACT_LEDGER, backfill, check, follow};
use soroscan_indexer::source::Source;
use soroscan_indexer::store::{FORGOTTEN, Progress, Range, Row, Store, WORKER, rows_of};
use stellar_strkey::Contract;
use stellar_xdr::{Limits, ScVal, VecM, WriteXdr};
use stored::{piece, with_store};
use tokio::sync::OnceCell;
use tokio::time::{sleep, timeout};
use tower::ServiceExt;

const WEEK: i64 = 7 * 24 * 3600;
// a Thursday, 2025-07-31, on which a week of the database begins
const START: i64 = 2900 * WEEK;
const FIRST: u32 = FIRST_CONTRACT_LEDGER;
const PER_WEEK: u32 = 336; // two an hour
const WEEKS: u32 = 8;

// the last ledger is the first one after the eight weeks, so exactly the last
// two of them stay in any case
const LAST: u32 = FIRST + WEEKS * PER_WEEK;
const OLD_WEEKS: u32 = WEEKS - 2;
const LAST_OLD: u32 = FIRST + OLD_WEEKS * PER_WEEK - 1;

// the index begins before the first contract, ends in the week after the old
// ones, and has a seam in the third
const INDEXED: Ledgers<u32> = FIRST - 5..LAST_OLD + 100;
const SEAM: u32 = FIRST + 2 * PER_WEEK + 77;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum What {
  Succeeded,
  /// After its contract had started, so there is an event of it.
  Failed,
  NeverStarted,
  /// The network ran a function of a new contract.
  Created,
  CreationFailed,
  Paid,
}

#[derive(Debug, Clone, PartialEq)]
struct Happened {
  ledger: u32,
  what: What,
  contract: u8,
  function: &'static str,
  argument: u32,
  fee: i64,
  hash: [u8; 32],
}

impl Happened {
  fn is_stored(&self) -> bool {
    match self.what {
      What::Succeeded | What::Failed | What::Created | What::CreationFailed => true,
      What::NeverStarted | What::Paid => false,
    }
  }

  fn is_call(&self) -> bool {
    match self.what {
      What::Succeeded | What::Failed | What::NeverStarted => true,
      What::Created | What::CreationFailed | What::Paid => false,
    }
  }

  fn succeeded(&self) -> bool {
    match self.what {
      What::Succeeded | What::Created | What::Paid => true,
      What::Failed | What::NeverStarted | What::CreationFailed => false,
    }
  }

  fn json(&self) -> Value {
    json!({
      "tx_hash": hex(&self.hash),
      "ledger": self.ledger,
      "closed_at": time(closes(self.ledger)).to_string(),
      "function": self.function,
      "args": [self.argument],
      "fee_charged": self.fee.to_string(),
    })
  }
}

fn hex(bytes: &[u8]) -> String {
  bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn time(second: i64) -> Timestamp {
  Timestamp::from_second(second).unwrap()
}

// every week has a ledger in its first second and one in its last
fn closes(ledger: u32) -> i64 {
  let place = i64::from(ledger) - i64::from(FIRST);
  let late = if place % 4 == 3 { 1799 } else { 0 };
  START + place * 1800 + late
}

fn week_of(ledger: u32) -> u32 {
  (ledger - FIRST) / PER_WEEK
}

fn random(seed: u64) -> u64 {
  let mut mixed = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
  mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
  mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
  mixed ^ (mixed >> 31)
}

fn happened(ledger: u32, place: u64) -> Happened {
  let pick = |number: u64| random(u64::from(ledger) * 1000 + 10 * (place + 1) + number);
  let what = match pick(0) % 20 {
    0..=11 => What::Succeeded,
    12..=14 => What::Failed,
    15 => What::NeverStarted,
    16 => What::Created,
    17 => What::CreationFailed,
    _ => What::Paid,
  };
  let functions = match what {
    What::Created | What::CreationFailed => ["__constructor", "init_asset", "__check_auth"],
    What::Succeeded | What::Failed | What::NeverStarted | What::Paid => ["swap", "mint", "burn"],
  };
  // one contract that was called in the first two weeks only, and one that was
  // called in the last one only
  let contract = match (week_of(ledger), pick(1) % 8) {
    (0 | 1, 0) => 8,
    (7, 0) => 9,
    (_, number) => u8::try_from(number % 5 + 1).unwrap(),
  };
  let mut hash = [0; 32];
  for (number, part) in (5..).zip(hash.chunks_mut(8)) {
    part.copy_from_slice(&pick(number).to_be_bytes());
  }
  Happened {
    ledger,
    what,
    contract,
    function: functions[usize::try_from(pick(2) % 3).unwrap()],
    argument: u32::try_from(pick(3) % 1000).unwrap(),
    fee: i64::try_from(100 + pick(4) % 5000).unwrap(),
    hash,
  }
}

/// The same every time. One function was called once, in the third week.
fn world() -> Vec<Happened> {
  let count = |ledger: u32| random(u64::from(ledger)) % 7;
  let mut out: Vec<Happened> = (FIRST..=LAST)
    .flat_map(|ledger| (0..count(ledger)).map(move |place| happened(ledger, place)))
    .collect();
  let third_week = |call: &&mut Happened| week_of(call.ledger) == 2 && call.contract == 1;
  let mut calls = out.iter_mut().filter(|call| call.what == What::Succeeded);
  calls.find(third_week).unwrap().function = "rare";
  // the newest call tells how old the others are
  let mut newest = happened(LAST, 99);
  newest.what = What::Succeeded;
  out.push(newest);
  out
}

fn by_ledger(world: &[Happened]) -> BTreeMap<u32, Vec<Happened>> {
  let mut out: BTreeMap<u32, Vec<Happened>> = BTreeMap::new();
  for event in world {
    out.entry(event.ledger).or_default().push(event.clone());
  }
  out
}

fn transaction(event: &Happened) -> Transaction {
  let contract = Address::Contract([event.contract; 32]);
  let source = Address::Account([200; 32]);
  let function = event.function.as_bytes().to_vec();
  let is_payment = event.what == What::Paid;
  let failed_to_create = event.what == What::CreationFailed;
  let kind = match event.what {
    What::Paid => Kind::Payment,
    What::Created | What::CreationFailed => Kind::CreateContract,
    What::Succeeded | What::Failed | What::NeverStarted => Kind::ContractCall,
  };
  let paid = Side {
    token: Token::Native,
    amount: Amount::Known(5),
  };
  let other = if is_payment {
    Address::Account([201; 32])
  } else {
    contract
  };
  let run = ContractUse {
    contract: [event.contract; 32],
    function: function.clone(),
    direct: true,
  };
  let arguments: VecM<ScVal> = vec![ScVal::U32(event.argument)].try_into().unwrap();
  let arguments = arguments.to_xdr(Limits::none()).unwrap();
  Transaction {
    hash: event.hash,
    inner_hash: None,
    fee: event.fee,
    listing: if failed_to_create {
      Listing::NewestOnly
    } else {
      Listing::Always
    },
    row: Line {
      succeeded: event.succeeded(),
      kind,
      operations: 1,
      source,
      other: Some(other),
      sent: is_payment.then_some(paid),
      received: None,
      function: event.is_call().then_some(function),
    },
    accounts: if is_payment {
      vec![source, other]
    } else {
      vec![source]
    },
    contracts: if is_payment || failed_to_create {
      Vec::new()
    } else {
      vec![run]
    },
    arguments: event.is_call().then_some(arguments),
    lives: Vec::new(),
  }
}

fn hash_of(ledger: u32) -> [u8; 32] {
  let mut hash = [7; 32];
  hash[..4].copy_from_slice(&ledger.to_be_bytes());
  hash
}

fn facts(world: &[Happened], ledgers: Ledgers<u32>) -> Vec<LedgerFacts> {
  let mut events = by_ledger(world);
  let mut facts = |sequence| LedgerFacts {
    sequence,
    hash: hash_of(sequence),
    previous_hash: hash_of(sequence - 1),
    protocol: 23,
    close_time: closes(sequence).try_into().unwrap(),
    fee_pool: 5,
    total_coins: 6,
    inflation: None,
    transactions: {
      let own = events.remove(&sequence).unwrap_or_default();
      own.iter().map(transaction).collect()
    },
    sums: Sums::default(),
    flows: Vec::new(),
    differences: Vec::new(),
  };
  ledgers.map(&mut facts).collect()
}

/// A folder that goes with its end.
struct Folder(PathBuf);

impl Folder {
  fn create() -> Self {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let number = COUNT.fetch_add(1, Ordering::Relaxed);
    let name = format!("soroscan-forget-{}-{number}", std::process::id());
    let folder = std::env::temp_dir().join(name);
    std::fs::create_dir_all(&folder).unwrap();
    Self(folder)
  }
}

impl Drop for Folder {
  fn drop(&mut self) {
    let _ = std::fs::remove_dir_all(&self.0);
  }
}

fn index_of(ledgers: &[LedgerFacts]) -> Folder {
  let folder = Folder::create();
  let room = Room {
    folder: folder.0.clone(),
    keep_free: None,
  };
  let mut store = IndexStore::open(room, false).unwrap();
  let seam = ledgers.partition_point(|ledger| ledger.sequence < SEAM);
  let (one, other) = ledgers.split_at(seam);
  for part in [one, other].into_iter().filter(|part| !part.is_empty()) {
    let mut chunk = Chunk::new(part[0].sequence);
    part.iter().for_each(|ledger| chunk.add(ledger).unwrap());
    let [first, last] = [&part[0], &part[part.len() - 1]].map(Link::from);
    store = store.add(chunk, Segment::new(first, last)).unwrap();
  }
  folder
}

/// Serves what happened as an archive does.
struct Archive {
  events: BTreeMap<u32, Vec<Happened>>,
  asked: Mutex<BTreeSet<u32>>,
}

impl Archive {
  fn of(world: &[Happened]) -> Self {
    Self {
      events: by_ledger(world),
      asked: Mutex::default(),
    }
  }

  fn ledger(&self, sequence: u32) -> CheckedLedger {
    let own = self.events.get(&sequence).map_or(&[][..], Vec::as_slice);
    let count = |succeeded| {
      let same = own.iter().filter(|event| event.succeeded() == succeeded);
      u32::try_from(same.count()).unwrap()
    };
    let call = |event: &Happened| Call {
      contract: [event.contract; 32],
      function: event.function.as_bytes().to_vec(),
      args: ScVal::U32(event.argument),
      tx_hash: event.hash,
      fee_charged: event.fee,
    };
    let calls = own.iter().filter(|event| event.is_stored()).map(call);
    CheckedLedger {
      sequence,
      hash: hash_of(sequence),
      previous_hash: hash_of(sequence - 1),
      omits_diagnostics: false,
      found: LedgerCalls {
        close_time: closes(sequence).try_into().unwrap(),
        successful: count(true),
        failed: count(false),
        calls: calls.collect(),
      },
    }
  }

  fn rows(&self, ledgers: Ledgers<u32>) -> Vec<Row> {
    let rows = ledgers.map(|sequence| rows_of(&self.ledger(sequence)).unwrap());
    rows.flatten().collect()
  }
}

impl Fetch for Archive {
  async fn fetch(&self, sequence: u32) -> Result<CheckedLedger> {
    if sequence > LAST {
      return Err(Error::NotAvailable(sequence));
    }
    self.asked.lock().unwrap().insert(sequence);
    Ok(self.ledger(sequence))
  }
}

const ALL: Range = Range {
  start: FIRST,
  end: LAST,
};

async fn filled(store: &Store, world: &[Happened]) {
  store.save(&[], Progress::Follow(FIRST - 1)).await.unwrap();
  let archive = Archive::of(world);
  backfill(store, &archive, ALL, 64).await.unwrap();
  assert_eq!(store.checkpoint(WORKER).await.unwrap(), Some(LAST));
  // older weeks are compressed, as on a server
  let old = time(closes(LAST) - 30 * 24 * 3600);
  let sql = format!(
    "SELECT compress_chunk(week) FROM
      show_chunks('contract_transactions', older_than => '{old}'::timestamptz) AS week"
  );
  run_sql(store.pool(), &sql).await;
}

async fn run_sql(pool: &Pool, sql: &str) {
  let client = pool.get().await.unwrap();
  let done = client.batch_execute(sql).await;
  done.unwrap_or_else(|error| panic!("{sql}: {error:?}"));
}

/// Everything that a database has of calls, line by line.
#[derive(Debug, Clone, PartialEq, Eq)]
struct State {
  calls: Vec<String>,
  counts: Vec<String>,
  checkpoints: Vec<String>,
  weeks: Vec<i64>,
}

async fn state(pool: &Pool) -> State {
  let client = pool.get().await.unwrap();
  let lines = async |sql: &str| -> Vec<String> {
    let rows = client.query(sql, &[]).await.unwrap();
    rows.iter().map(|row| row.get(0)).collect()
  };
  let weeks = "SELECT extract(epoch FROM range_start)::bigint FROM timescaledb_information.chunks
    WHERE hypertable_name = 'contract_transactions' ORDER BY 1";
  let weeks = client.query(weeks, &[]).await.unwrap();
  let calls = "SELECT t::text FROM contract_transactions t ORDER BY ledger, tx_hash";
  let counts = "SELECT h::text FROM contract_hours h ORDER BY hour, contract_id, function";
  let checkpoints = "SELECT name || ' ' || last_ledger FROM checkpoints ORDER BY 1";
  State {
    calls: lines(calls).await,
    counts: lines(counts).await,
    checkpoints: lines(checkpoints).await,
    weeks: weeks.iter().map(|row| row.get(0)).collect(),
  }
}

// what must be left when so many of the oldest weeks have gone
fn without_weeks(all: &State, world: &[Happened], gone: u32) -> State {
  let is_gone = |event: &&Happened| event.is_stored() && week_of(event.ledger) < gone;
  let calls = world.iter().filter(is_gone).count();
  let mut checkpoints = all.checkpoints.clone();
  if gone > 0 {
    let last = FIRST + gone * PER_WEEK - 1;
    checkpoints.push(format!("{FORGOTTEN} {last}"));
    checkpoints.sort_unstable();
  }
  let weeks = gone..=WEEKS;
  State {
    calls: all.calls[calls..].to_vec(),
    counts: all.counts.clone(),
    checkpoints,
    weeks: weeks.map(|week| START + i64::from(week) * WEEK).collect(),
  }
}

fn api(pool: &Pool, history: Option<Arc<History<SingleLedgers>>>) -> Router {
  let icons = Icons::new("https://horizon.example").unwrap();
  routes(pool.clone(), icons, history)
}

async fn opened(index: &Folder) -> Arc<History<SingleLedgers>> {
  // the index has the arguments of every call, so nobody reads a ledger
  let no_ledgers = Lake::Folder(PathBuf::from("no ledgers"));
  let no_ledgers = SingleLedgers::new(no_ledgers).unwrap();
  let history = Arc::new(History::new(index.0.clone(), no_ledgers));
  history.current.renew().await.unwrap();
  history
}

async fn ask(api: &Router, path: &str) -> (u16, Value) {
  let request = Request::get(path).body(Body::empty()).unwrap();
  let response = api.clone().oneshot(request).await.unwrap();
  let status = response.status().as_u16();
  let body = to_bytes(response.into_body(), 1 << 24).await.unwrap();
  (status, serde_json::from_slice(&body).unwrap())
}

#[derive(Debug, Clone)]
struct Question {
  contract: u8,
  function: Option<&'static str>,
  from: Option<i64>,
  to: Option<i64>,
  limit: usize,
}

impl Question {
  fn path(&self) -> String {
    let contract = Contract([self.contract; 32]);
    let mut path = format!("/contracts/{contract}/transactions?limit={}", self.limit);
    if let Some(function) = self.function {
      path.push_str(&format!("&function={function}"));
    }
    for (name, second) in [("from", self.from), ("to", self.to)] {
      if let Some(second) = second {
        path.push_str(&format!("&{name}={}", time(second)));
      }
    }
    path
  }

  fn asks_for(&self, event: &Happened) -> bool {
    let closed_at = closes(event.ledger);
    let function = self.function.unwrap_or(event.function);
    event.contract == self.contract
      && event.function == function
      && self.from.is_none_or(|from| closed_at >= from)
      && self.to.is_none_or(|to| closed_at <= to)
  }
}

fn questions() -> Vec<Question> {
  let end_of_old = START + i64::from(OLD_WEEKS) * WEEK;
  let day = 24 * 3600;
  // small pages where there are few
  let times = [
    (None, None, 50),
    (Some(START + 10 * day), None, 50),
    (None, Some(START + 15 * day + 1800), 50),
    (Some(end_of_old), None, 20),
    (Some(end_of_old - 3 * day), Some(end_of_old + 3 * day), 7),
    (None, Some(end_of_old - 1), 50),
    (Some(START + 20 * day), Some(START + 22 * day), 7),
  ];
  let mut out = Vec::new();
  for contract in [1, 2, 8, 9, 77] {
    for function in [None, Some("swap"), Some("rare"), Some("init_asset")] {
      for (from, to, limit) in times {
        out.push(Question {
          contract,
          function,
          from,
          to,
          limit,
        });
      }
    }
  }
  out
}

/// All pages one after the other.
async fn walk(api: &Router, question: &Question) -> Vec<Value> {
  let path = question.path();
  let mut pages = Vec::new();
  let mut cursor = String::new();
  loop {
    let (status, page) = ask(api, &format!("{path}{cursor}")).await;
    assert_eq!(status, 200, "{path}{cursor}: {page}");
    let next = page["next_cursor"].as_str().map(str::to_owned);
    pages.push(page);
    match next {
      Some(next) => cursor = format!("&cursor={next}"),
      None => return pages,
    }
  }
}

// up to its last ledger the history tells every call, later ones come from the
// database
fn is_told(event: &Happened) -> bool {
  if INDEXED.contains(&event.ledger) {
    event.is_call()
  } else {
    event.is_stored()
  }
}

fn sorted(mut calls: Vec<Value>) -> Vec<Value> {
  let position = |call: &Value| (call["ledger"].as_u64(), call["tx_hash"].to_string());
  calls.sort_by_key(position);
  calls
}

// what the API says besides the lists of calls
async fn other_answers(api: &Router) -> Vec<(String, (u16, Value))> {
  let contracts = [1, 2, 8, 9, 77].map(|contract| format!("{}", Contract([contract; 32])));
  let contracts = contracts.join(",");
  let mut paths = vec!["/status".to_owned(), "/contracts/busiest".to_owned()];
  for period in ["day", "week", "month", "year"] {
    paths.push(format!("/contracts/activity?period={period}"));
    paths.push(format!(
      "/contracts/counts?period={period}&contracts={contracts}"
    ));
  }
  let ledgers = (FIRST..=LAST + 2).step_by(5);
  paths.extend(ledgers.map(|ledger| format!("/ledgers/{ledger}/soroban")));
  let mut out = Vec::new();
  for path in paths {
    let (status, mut answer) = ask(api, &path).await;
    answer.as_object_mut().unwrap().remove("behind_seconds"); // it goes on
    out.push((path, (status, answer)));
  }
  out
}

#[tokio::test(flavor = "multi_thread")]
async fn with_the_history_no_answer_changes() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let api = api(store.pool(), Some(opened(&index).await));
    let mut pages = Vec::new();
    for question in questions() {
      let own = walk(&api, &question).await;
      let calls = own
        .iter()
        .flat_map(|page| page["transactions"].as_array().unwrap());
      let wanted = world.iter().filter(|event| is_told(event));
      let wanted = wanted.filter(|event| question.asks_for(event));
      let wanted = wanted.map(Happened::json).collect();
      let found = calls.cloned().collect();
      assert_eq!(sorted(found), sorted(wanted), "{}", question.path());
      pages.push(own);
    }
    let others = other_answers(&api).await;

    let all = state(store.pool()).await;
    forget(store.pool(), &index.0, true).await.unwrap();
    let left = state(store.pool()).await;
    assert_eq!(left, without_weeks(&all, &world, OLD_WEEKS));
    assert!(left.calls.len() * 3 < all.calls.len());

    // the program before keeps some answers in memory
    let api = self::api(store.pool(), Some(opened(&index).await));
    for (question, before) in questions().iter().zip(&pages) {
      assert_eq!(walk(&api, question).await, *before, "{}", question.path());
    }
    for (before, now) in others.iter().zip(&other_answers(&api).await) {
      assert_eq!(now, before);
    }
  })
  .await;
}

struct Page {
  json: Value,
  next: Option<(u32, [u8; 32])>,
  /// Whether it cannot be told without a deleted week.
  lacks: bool,
}

// a page out of the database alone, made from the list of what happened
fn stored_page(world: &[Happened], question: &Question, below: Option<(u32, [u8; 32])>) -> Page {
  let position = |event: &Happened| (event.ledger, event.hash);
  let calls = world.iter().filter(|event| event.is_stored());
  let calls = calls.filter(|event| question.asks_for(event));
  let mut calls: Vec<&Happened> = calls
    .filter(|event| below.is_none_or(|below| position(event) < below))
    .collect();
  calls.sort_by_key(|event| std::cmp::Reverse(position(event)));
  // one more tells whether there is another page
  calls.truncate(question.limit + 1);
  let lacks = calls.iter().any(|event| event.ledger <= LAST_OLD);
  let more = calls.len() > question.limit;
  calls.truncate(question.limit);
  let next = calls.last().filter(|_| more);
  let transactions: Vec<Value> = calls.iter().map(|event| event.json()).collect();
  let mut json = json!({"transactions": transactions});
  if let Some(last) = next {
    json["next_cursor"] = json!(format!("{}-{}", last.ledger, hex(&last.hash)));
  }
  Page {
    json,
    next: next.map(|event| position(event)),
    lacks,
  }
}

fn refused() -> (u16, Value) {
  (503, json!({"error": "the history is not open"}))
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_history_no_answer_is_silently_shorter() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let api = api(store.pool(), None);
    let end_of_old = START + i64::from(OLD_WEEKS) * WEEK;
    let (mut whole, mut lacking, mut careful) = (0, 0, 0);
    for deleted in [false, true] {
      if deleted {
        forget(store.pool(), &index.0, true).await.unwrap();
      }
      for question in questions() {
        let mut below = None;
        // each page once, also after one that was refused: somebody can have
        // its cursor from the time before
        loop {
          let page = stored_page(&world, &question, below);
          let cursor = below.map(|(ledger, hash)| format!("&cursor={ledger}-{}", hex(&hash)));
          let path = question.path() + &cursor.unwrap_or_default();
          let answer = ask(&api, &path).await;
          if deleted && page.lacks {
            assert_eq!(answer, refused(), "{path}");
            lacking += 1;
          } else if answer.0 == 503 {
            // nothing is missing, but the counts cannot tell that
            let is_later = question.from.is_some_and(|from| from >= end_of_old);
            assert!(deleted && !is_later, "{path}");
            careful += 1;
          } else {
            assert_eq!(answer, (200, page.json), "{path}");
            whole += 1;
          }
          below = page.next;
          if below.is_none() {
            break;
          }
        }
      }
    }
    println!("{whole} whole, {lacking} lacking, {careful} refused to be careful");
    assert!(whole > 300 && lacking > 200 && careful < 10);

    for ledger in FIRST - 3..=LAST + 2 {
      let own = world.iter().filter(|event| event.ledger == ledger);
      let own: Vec<&Happened> = own.filter(|event| event.is_stored()).collect();
      let contracts: BTreeSet<u8> = own.iter().map(|event| event.contract).collect();
      let functions: BTreeSet<&str> = own.iter().map(|event| event.function).collect();
      let wanted = json!({
        "invocations": own.len(),
        "contracts": contracts.len(),
        "functions": functions.len(),
        "indexed": ledger <= LAST,
      });
      let is_deleted = (FIRST..=LAST_OLD).contains(&ledger);
      let wanted = if is_deleted { refused() } else { (200, wanted) };
      let path = format!("/ledgers/{ledger}/soroban");
      assert_eq!(ask(&api, &path).await, wanted, "{path}");
    }
  })
  .await;
}

#[test]
fn any_page_without_the_history_is_whole_or_refused() {
  let end_of_old = START + i64::from(OLD_WEEKS) * WEEK;
  let any_time = START - WEEK..START + i64::from(WEEKS + 1) * WEEK;
  let time = prop_oneof![any_time, end_of_old - 7200..end_of_old + 7200];
  let function = prop::sample::select(vec![None, Some("swap"), Some("mint"), Some("rare")]);
  let question = (
    1..10u8,
    function,
    prop::option::of(time.clone()),
    prop::option::of(time),
    1..51usize,
    prop::option::of((FIRST - 5..=LAST + 5, any::<[u8; 32]>())),
    any::<bool>(),
  );
  let runtime = tokio::runtime::Runtime::new().unwrap();
  runtime.block_on(with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    forget(store.pool(), &index.0, true).await.unwrap();
    let api = api(store.pool(), None);
    let mut runner = TestRunner::deterministic();
    let (mut whole, mut refusals) = (0, 0);
    for _ in 0..2000 {
      let tree = question.new_tree(&mut runner).unwrap();
      let (contract, function, mut from, mut to, limit, mut below, searches) = tree.current();
      if from.zip(to).is_some_and(|(from, to)| from > to) {
        (from, to) = (to, from);
      }
      let question = Question {
        contract,
        function,
        from,
        to,
        limit,
      };
      let mut path = question.path();
      if let Some((ledger, hash)) = &mut below {
        // a search for a function goes on below a whole ledger
        if searches && function.is_some() {
          *hash = [0; 32];
          path.push_str(&format!("&cursor=scan-{ledger}"));
        } else {
          path.push_str(&format!("&cursor={ledger}-{}", hex(hash)));
        }
      }
      let page = stored_page(&world, &question, below);
      let answer = ask(&api, &path).await;
      if answer.0 == 503 {
        assert_eq!(answer, refused());
        let hour = |second: i64| second.div_euclid(3600);
        let deleted = world.iter().filter(|event| event.is_stored());
        let mut deleted = deleted.filter(|event| event.ledger <= LAST_OLD);
        let of_hours = Question {
          from: from.map(|from| hour(from) * 3600),
          to: to.map(|to| hour(to) * 3600 + 3599),
          ..question
        };
        assert!(deleted.any(|event| of_hours.asks_for(event)), "{path}");
        refusals += 1;
      } else {
        assert_eq!(answer, (200, page.json), "{path}");
        assert!(!page.lacks, "{path}");
        whole += 1;
      }
    }
    println!("{whole} whole, {refusals} refused");
    assert!(whole > 300 && refusals > 300);
  }));
}

fn of_week(week: u32, column: &str) -> String {
  let start = time(START + i64::from(week) * WEEK);
  let end = time(START + i64::from(week + 1) * WEEK);
  format!("{column} >= '{start}' AND {column} < '{end}'")
}

// counts the calls that are stored for a week anew
fn recount(week: u32) -> String {
  format!(
    "DELETE FROM contract_hours WHERE {};
     INSERT INTO contract_hours (hour, contract_id, function, calls, fees, first_called_at, last_called_at)
     SELECT date_bin('1 hour', ledger_closed_at, 'epoch'), contract_id, function,
       count(*), sum(fee_charged), min(ledger_closed_at), max(ledger_closed_at)
     FROM contract_transactions WHERE {} GROUP BY 1, 2, 3",
    of_week(week, "hour"),
    of_week(week, "ledger_closed_at")
  )
}

async fn error_of(store: &Store, index: &Folder) -> String {
  let outcome = forget(store.pool(), &index.0, true).await;
  outcome.unwrap_err().to_string()
}

// a call of the third week that is alone in its ledger with its contract and
// function, and not the only one of its contract
fn chosen(world: &[Happened]) -> &Happened {
  let is_alone = |call: &&Happened| {
    let same = |other: &&Happened| {
      (other.ledger, other.contract, other.function) == (call.ledger, call.contract, call.function)
    };
    world.iter().filter(same).count() == 1
  };
  let mut calls = world.iter().filter(|call| call.what == What::Succeeded);
  let in_third_week = |call: &&Happened| week_of(call.ledger) == 2 && call.ledger % 4 == 2;
  let chosen = calls.find(|call| in_third_week(call) && call.function == "swap" && is_alone(call));
  chosen.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_week_stays_when_anything_of_it_is_different_in_the_database() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let all = state(store.pool()).await;
    let calls_of_week = of_week(2, "ledger_closed_at");
    let counts_of_week = of_week(2, "hour");
    let keep = format!(
      "CREATE TABLE kept_calls AS SELECT * FROM contract_transactions WHERE {calls_of_week};
       CREATE TABLE kept_counts AS SELECT * FROM contract_hours WHERE {counts_of_week}"
    );
    run_sql(store.pool(), &keep).await;
    let undo = format!(
      "DELETE FROM contract_transactions WHERE {calls_of_week};
       INSERT INTO contract_transactions SELECT * FROM kept_calls;
       DELETE FROM contract_hours WHERE {counts_of_week};
       INSERT INTO contract_hours SELECT * FROM kept_counts"
    );

    let call = chosen(&world);
    let (ledger, contract) = (call.ledger, Contract([call.contract; 32]));
    let own = format!("tx_hash = '\\x{}'", hex(&call.hash));
    let own_count = format!(
      "(hour, contract_id, function) = (
         SELECT date_bin('1 hour', ledger_closed_at, 'epoch'), contract_id, function
         FROM contract_transactions WHERE {own}
       )"
    );
    let count = |change: &str| format!("UPDATE contract_hours SET {change} WHERE {own_count}");
    let recount = recount(2);
    // the time of a compressed call cannot be changed where it is
    let stored = |change: &str| {
      format!(
        "CREATE TEMP TABLE moved ON COMMIT DROP AS SELECT * FROM contract_transactions WHERE {own};
         DELETE FROM contract_transactions WHERE {own};
         UPDATE moved SET {change};
         INSERT INTO contract_transactions SELECT * FROM moved;
         {recount}"
      )
    };
    let hour = time(closes(ledger) / 3600 * 3600);
    let one_count = format!(
      "the stored calls add up to something else than 1 of the counts, the first of them in the hour from {hour}"
    );
    let missing = format!(
      "ledger {ledger}: calls of swap on {contract}: 0 are stored, the index has 1 that succeeded and 0 that failed"
    );
    let never = "0 that succeeded and 0 that failed";
    let copy = "INSERT INTO contract_transactions (contract_id, tx_hash, ledger, ledger_closed_at, function, args, fee_charged)
      SELECT contract_id, sha256(tx_hash), ledger, ledger_closed_at, function, args, fee_charged
      FROM contract_transactions WHERE";
    for (damage, wanted) in [
      (count("calls = calls + 1"), &*one_count),
      (count("fees = fees - 1"), &one_count),
      (
        count("first_called_at = first_called_at - interval '1 second'"),
        &one_count,
      ),
      (
        count("last_called_at = last_called_at + interval '1 second'"),
        &one_count,
      ),
      (
        format!("DELETE FROM contract_hours WHERE {own_count}"),
        &one_count,
      ),
      (
        format!(
          "INSERT INTO contract_hours SELECT '{hour}', contract_id, id, 1, 100, '{hour}', '{hour}'
           FROM contract_transactions, functions WHERE {own} AND name = 'rare'"
        ),
        &one_count,
      ),
      (
        format!("DELETE FROM contract_transactions WHERE {own}"),
        &one_count,
      ),
      (
        format!("DELETE FROM contract_transactions WHERE {own}; {recount}"),
        &missing,
      ),
      (format!("{copy} {own}; {recount}"), "2 are stored"),
      (
        stored("function = (SELECT id FROM functions WHERE name = 'rare')"),
        never,
      ),
      (
        stored("contract_id = (SELECT id FROM contracts WHERE get_byte(contract_id, 0) = 8)"),
        never,
      ),
      (stored("ledger = ledger + 1"), "but a call of it is stored with"),
      (stored("ledger = ledger + 5000"), "at the time of other ledgers"),
      (
        stored("ledger_closed_at = ledger_closed_at + interval '1 second'"),
        "but a call of it is stored with",
      ),
      (
        stored("tx_hash = sha256(tx_hash)"),
        "the index does not find the hash of a stored call",
      ),
    ] {
      run_sql(store.pool(), &damage).await;
      let before = state(store.pool()).await;
      let error = error_of(&store, &index).await;
      assert!(error.contains(wanted), "{damage}: {error}");
      // the two weeks before went the first time
      let mut after = state(store.pool()).await;
      let expected = without_weeks(&all, &world, 2);
      assert_eq!(after.weeks, expected.weeks, "{damage}");
      assert_eq!(after.checkpoints, expected.checkpoints);
      assert_eq!(after.counts, before.counts);
      let gone = before.calls.len() - after.calls.len();
      assert_eq!(after.calls, before.calls[gone..]);

      run_sql(store.pool(), &undo).await;
      after = state(store.pool()).await;
      assert_eq!(after, expected, "{damage}");
    }
    forget(store.pool(), &index.0, true).await.unwrap();
    let left = state(store.pool()).await;
    assert_eq!(left, without_weeks(&all, &world, OLD_WEEKS));
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_week_stays_when_anything_of_it_is_different_in_the_index() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let all = state(store.pool()).await;
    let right = facts(&world, INDEXED);
    let call = chosen(&world);
    assert_ne!(call.contract, 3);
    let place = usize::try_from(call.ledger - INDEXED.start).unwrap();
    let own = right[place]
      .transactions
      .iter()
      .position(|transaction| transaction.hash == call.hash)
      .unwrap();
    let is_created = |event: &&Happened| week_of(event.ledger) == 2 && event.what == What::Created;
    let created = world.iter().find(is_created).unwrap();
    let place_of_created = usize::try_from(created.ledger - INDEXED.start).unwrap();
    type Damage<'a> = Box<dyn Fn(&mut [LedgerFacts]) + 'a>;
    let change = |change: fn(&mut Transaction)| -> Damage {
      Box::new(move |ledgers| change(&mut ledgers[place].transactions[own]))
    };
    let no_hash = "the index does not find the hash of a stored call";
    let never = "1 are stored, the index has 0 that succeeded and 0 that failed";
    let damages: [(Damage, &str); 10] = [
      (
        Box::new(|ledgers| drop(ledgers[place].transactions.remove(own))),
        never,
      ),
      (
        Box::new(|ledgers| {
          let moved = ledgers[place].transactions.remove(own);
          ledgers[place + 1].transactions.push(moved);
        }),
        never,
      ),
      (change(|call| call.hash[2] ^= 1), no_hash),
      (
        change(|call| {
          call.row.function = Some(b"mint".to_vec());
          call.contracts[0].function = b"mint".to_vec();
        }),
        "calls of",
      ),
      (
        change(|call| {
          call.row.other = Some(Address::Contract([3; 32]));
          call.contracts[0].contract = [3; 32];
        }),
        "calls of",
      ),
      (
        // no call any more
        change(|call| {
          call.row.kind = Kind::CreateContract;
          call.row.function = None;
          call.arguments = None;
        }),
        never,
      ),
      (
        Box::new(|ledgers| {
          let mut other = ledgers[place].transactions[own].clone();
          other.hash[0] ^= 1;
          ledgers[place].transactions.push(other);
        }),
        "1 are stored, the index has 2 that succeeded",
      ),
      (
        Box::new(|ledgers| {
          let mut other = ledgers[place].transactions[own].clone();
          other.row.other = Some(Address::Contract([111; 32]));
          other.contracts[0].contract = [111; 32];
          other.hash[0] ^= 1;
          ledgers[place].transactions.push(other);
        }),
        "is not stored",
      ),
      (
        Box::new(|ledgers| ledgers[place].close_time += 1),
        "but a call of it is stored with",
      ),
      (
        Box::new(|ledgers| {
          let transactions = &mut ledgers[place_of_created].transactions;
          transactions.retain(|transaction| transaction.hash != created.hash);
        }),
        no_hash,
      ),
    ];
    for (number, (damage, wanted)) in damages.iter().enumerate() {
      let mut damaged = right.clone();
      damage(&mut damaged);
      assert_ne!(damaged, right);
      let error = error_of(&store, &index_of(&damaged)).await;
      assert!(error.contains(wanted), "{number}: {error}");
      let left = state(store.pool()).await;
      assert_eq!(left, without_weeks(&all, &world, 2), "{number}");
    }
    let index = index_of(&right);
    forget(store.pool(), &index.0, true).await.unwrap();
    let left = state(store.pool()).await;
    assert_eq!(left, without_weeks(&all, &world, OLD_WEEKS));
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_weeks_go_that_are_old_enough_and_in_the_index() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let all = state(store.pool()).await;
    let forget = async |ledgers: Ledgers<u32>| {
      let index = index_of(&facts(&world, ledgers));
      let outcome = forget(store.pool(), &index.0, true).await;
      (outcome, state(store.pool()).await)
    };
    // the index begins one ledger too late
    let too_late = |first: u32| {
      let index = first + 1;
      format!("the index begins at ledger {index}, but calls are compared from ledger {first} on")
    };
    let (outcome, left) = forget(FIRST + 1..INDEXED.end).await;
    assert_eq!(outcome.unwrap_err().to_string(), too_late(FIRST));
    assert_eq!(left, all);
    // its last ledger is the last one of a week, and then the one after it
    let fourth = FIRST + 3 * PER_WEEK;
    for (end, gone) in [(fourth, 2), (fourth + 1, 3)] {
      let (outcome, left) = forget(FIRST..end).await;
      outcome.unwrap();
      assert_eq!(left, without_weeks(&all, &world, gone));
    }
    // the deleted ones do not have to be in it any more
    let (outcome, left) = forget(fourth + 1..INDEXED.end).await;
    assert_eq!(outcome.unwrap_err().to_string(), too_late(fourth));
    assert_eq!(left, without_weeks(&all, &world, 3));
    let (outcome, left) = forget(fourth..fourth + PER_WEEK + 1).await;
    outcome.unwrap();
    assert_eq!(left, without_weeks(&all, &world, 4));
    // the newest call is one second too early for the last week, and then not
    for (newest, gone) in [(LAST - 1, OLD_WEEKS - 1), (LAST, OLD_WEEKS)] {
      let sql = format!("UPDATE checkpoints SET last_ledger = {newest} WHERE name = '{WORKER}'");
      run_sql(store.pool(), &sql).await;
      let (outcome, mut left) = forget(FIRST..LAST + 1).await;
      outcome.unwrap();
      for checkpoint in &mut left.checkpoints {
        *checkpoint =
          checkpoint.replace(&format!("{WORKER} {newest}"), &format!("{WORKER} {LAST}"));
      }
      assert_eq!(left, without_weeks(&all, &world, gone));
    }
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_hour_in_two_pieces_of_the_table_stays() {
  with_store(|store| async move {
    let pieces = "SELECT set_chunk_time_interval('contract_transactions', interval '90 minutes')";
    run_sql(store.pool(), pieces).await;
    let mut world = world();
    world.retain(|event| event.ledger < FIRST + 12 || event.ledger == LAST);
    // the second hour has calls on both sides of the cut
    for ledger in [FIRST + 2, FIRST + 3] {
      let mut call = happened(ledger, 50);
      call.what = What::Succeeded;
      world.push(call);
    }
    filled(&store, &world).await;
    let before = state(store.pool()).await;
    assert!(before.weeks.contains(&(START + 90 * 60)));
    let index = index_of(&facts(&world, INDEXED));
    let error = error_of(&store, &index).await;
    let hour = time(START + 3600);
    assert!(
      error.contains("the stored calls add up to something else than"),
      "{error}"
    );
    assert!(
      error.ends_with(&format!("in the hour from {hour}")),
      "{error}"
    );
    assert_eq!(state(store.pool()).await, before);
  })
  .await;
}

async fn url_of(pool: &Pool) -> String {
  let client = pool.get().await.unwrap();
  let name = client.query_one("SELECT current_database()::text", &[]);
  let name: String = name.await.unwrap().get(0);
  let url = std::env::var("TEST_DATABASE_URL").unwrap();
  let server = url.split('?').next().unwrap();
  format!("{}/{name}", server.rsplit_once('/').unwrap().0)
}

fn program(url: &str, index: &Folder, flags: &[&str]) -> Command {
  let mut command = Command::new(env!("CARGO_BIN_EXE_indexer"));
  command.arg("forget").args(flags);
  command
    .env("DATABASE_URL", url)
    .env("HISTORY_DIR", &index.0);
  command.stdout(Stdio::piped()).stderr(Stdio::piped());
  command
}

fn said(output: &Output) -> Vec<String> {
  let error = String::from_utf8_lossy(&output.stderr);
  assert!(output.status.success(), "{error}");
  let said = String::from_utf8_lossy(&output.stdout);
  said.lines().map(str::to_owned).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_program_names_the_weeks_and_deletes_them_only_when_told_to() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let url = url_of(store.pool()).await;
    let run = |flags: &[&str]| program(&url, &index, flags).output().unwrap();
    let all = state(store.pool()).await;

    let calls_of = |week| {
      let own = world.iter().filter(|event| event.is_stored());
      own.filter(|event| week_of(event.ledger) == week).count()
    };
    let lines = said(&run(&[]));
    let first = format!(
      "2025-07-31 00:00 to 2025-08-07 00:00, ledgers {FIRST} to {}, {} calls, ",
      FIRST + PER_WEEK - 1,
      calls_of(0)
    );
    assert!(lines[0].starts_with(&first), "{}", lines[0]);
    let last = format!(
      "2025-09-04 00:00 to 2025-09-11 00:00, ledgers {} to {LAST_OLD}, {} calls, ",
      FIRST + 5 * PER_WEEK,
      calls_of(5)
    );
    assert!(lines[5].starts_with(&last), "{}", lines[5]);
    let sum: usize = (0..OLD_WEEKS).map(calls_of).sum();
    let sum = format!("6 weeks can go, with {sum} calls and ");
    assert!(lines[6].starts_with(&sum), "{}", lines[6]);
    assert!(lines[6].ends_with(" MB; 3 later ones stay"), "{}", lines[6]);
    assert_eq!(lines[7..], ["nothing was deleted, that takes --delete"]);
    assert_eq!(state(store.pool()).await, all);

    for flags in [&["--remove"][..], &["--delete", "--delete"], &["delete"]] {
      assert!(!run(flags).status.success(), "{flags:?}");
    }
    let nowhere = Folder(PathBuf::from("no such folder"));
    let output = program(&url, &nowhere, &["--delete"]).output().unwrap();
    assert!(!output.status.success());
    assert_eq!(state(store.pool()).await, all);

    let deleted = said(&run(&["--delete"]));
    assert_eq!(deleted[..7], lines[..7]);
    let own = format!("deleted: {}; compared were ", lines[0]);
    assert!(deleted[7].starts_with(&own), "{}", deleted[7]);
    let is_created = |event: &&Happened| match event.what {
      What::Created | What::CreationFailed => week_of(event.ledger) == 0,
      What::Succeeded | What::Failed | What::NeverStarted | What::Paid => false,
    };
    let by_network = world.iter().filter(is_created).count();
    let own = format!(
      " counts and {} calls, of which the network had started {by_network} itself",
      calls_of(0)
    );
    assert!(deleted[7].ends_with(&own), "{}", deleted[7]);
    assert_eq!(deleted.len(), 13);
    let left = without_weeks(&all, &world, OLD_WEEKS);
    assert_eq!(state(store.pool()).await, left);

    let nothing = "0 weeks can go, with 0 calls and 0 MB; 3 later ones stay";
    let before = format!("calls up to ledger {LAST_OLD} were deleted before");
    assert_eq!(said(&run(&["--delete"])), [&before, nothing]);
    assert_eq!(state(store.pool()).await, left);
  })
  .await;
}

// a program that was killed keeps its lock until the database notices
async fn until_nobody_deletes(pool: &Pool) {
  let sql = "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'
    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())";
  let client = pool.get().await.unwrap();
  let free = async {
    while client.query_one(sql, &[]).await.unwrap().get::<_, i64>(0) > 0 {
      sleep(Duration::from_millis(5)).await;
    }
  };
  timeout(Duration::from_secs(20), free).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_program_that_is_killed_leaves_whole_weeks() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let url = url_of(store.pool()).await;
    let all = state(store.pool()).await;
    let (mut kills, mut seen) = (0, BTreeSet::new());
    loop {
      let mut running = program(&url, &index, &["--delete"]).spawn().unwrap();
      // a little later each time, or it might never get to the end of a week
      sleep(Duration::from_millis(5 * kills)).await;
      let ended = running.try_wait().unwrap();
      running.kill().unwrap();
      running.wait().unwrap();
      until_nobody_deletes(store.pool()).await;
      let left = state(store.pool()).await;
      let gone = WEEKS + 1 - u32::try_from(left.weeks.len()).unwrap();
      assert_eq!(left, without_weeks(&all, &world, gone));
      seen.insert(gone);
      if let Some(status) = ended {
        assert!(status.success());
        break;
      }
      kills += 1;
    }
    println!("{kills} kills, after which so many weeks were gone: {seen:?}");
    assert!(kills > 10 && seen.len() > 2, "{kills} kills, {seen:?}");
    assert_eq!(seen.last(), Some(&OLD_WEEKS));
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_programs_at_once_do_the_work_of_one() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let url = url_of(store.pool()).await;
    let all = state(store.pool()).await;
    let other = "another program deletes stored calls at this moment";

    let client = store.pool().get().await.unwrap();
    client
      .batch_execute("SELECT pg_advisory_lock(7640892)")
      .await
      .unwrap();
    assert_eq!(error_of(&store, &index).await, other);
    assert_eq!(state(store.pool()).await, all);
    // what only looks does not wait
    said(&program(&url, &index, &[]).output().unwrap());
    client
      .batch_execute("SELECT pg_advisory_unlock(7640892)")
      .await
      .unwrap();

    let programs = [0; 4].map(|_| program(&url, &index, &["--delete"]).spawn().unwrap());
    let outputs = programs.map(|program| program.wait_with_output().unwrap());
    let ended_well = outputs.iter().filter(|output| output.status.success());
    assert!(ended_well.count() > 0);
    for output in outputs.iter().filter(|output| !output.status.success()) {
      let error = String::from_utf8_lossy(&output.stderr);
      assert_eq!(error, format!("indexer: {other}\n"));
    }
    let left = state(store.pool()).await;
    assert_eq!(left, without_weeks(&all, &world, OLD_WEEKS));
  })
  .await;
}

async fn until_waiting(pool: &Pool, programs: i64) {
  let sql = "SELECT count(*) FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'";
  let client = pool.get().await.unwrap();
  let wait = async {
    while client.query_one(sql, &[]).await.unwrap().get::<_, i64>(0) < programs {
      sleep(Duration::from_millis(5)).await;
    }
  };
  timeout(Duration::from_secs(9), wait).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_stored_at_the_last_moment_is_not_lost() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let all = state(store.pool()).await;
    let mut other = store.pool().get().await.unwrap();
    let copy = |time: &str, hours: i64| {
      format!(
        "INSERT INTO contract_transactions (contract_id, tx_hash, ledger, ledger_closed_at, function, args, fee_charged)
         SELECT contract_id, sha256(tx_hash), ledger - {hours} * 2, ledger_closed_at - {hours} * interval '1 hour', function, args, fee_charged
         FROM contract_transactions WHERE {time} ORDER BY tx_hash LIMIT 1"
      )
    };

    // into the week, before the program has it for itself
    let writer = other.transaction().await.unwrap();
    let into_the_week = copy(&of_week(0, "ledger_closed_at"), 0);
    writer.batch_execute(&into_the_week).await.unwrap();
    writer.batch_execute(&recount(0)).await.unwrap();
    let (error, ()) = tokio::join!(error_of(&store, &index), async {
      until_waiting(store.pool(), 1).await;
      writer.commit().await.unwrap();
    });
    assert!(error.contains("are stored, the index has"), "{error}");
    let left = state(store.pool()).await;
    assert_eq!(left.weeks, all.weeks);
    assert_eq!(left.checkpoints, all.checkpoints);
    assert_eq!(left.calls.len(), all.calls.len() + 1);
    let remove = format!(
      "DELETE FROM contract_transactions WHERE tx_hash IN (SELECT sha256(tx_hash) FROM contract_transactions); {}",
      recount(0)
    );
    run_sql(store.pool(), &remove).await;
    assert_eq!(state(store.pool()).await, all);

    // into a week before it, when it was compared already
    let writer = other.transaction().await.unwrap();
    writer.batch_execute(&copy(&of_week(0, "ledger_closed_at"), 7 * 24)).await.unwrap();
    let own_checkpoint = "UPDATE checkpoints SET updated_at = now() WHERE name = 'worker'";
    writer.batch_execute(own_checkpoint).await.unwrap();
    let (error, ()) = tokio::join!(error_of(&store, &index), async {
      until_waiting(store.pool(), 1).await;
      writer.commit().await.unwrap();
    });
    let older = "older calls than those of the week to delete were stored in the meantime";
    assert_eq!(error, older);
    let left = state(store.pool()).await;
    assert_eq!(left.weeks[1..], all.weeks);
    assert_eq!(left.checkpoints, all.checkpoints);
    assert_eq!(left.calls.len(), all.calls.len() + 1);
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_writer_that_waits_for_a_week_that_goes_stores_nothing() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let all = state(store.pool()).await;
    let mut other = store.pool().get().await.unwrap();
    let writer = other.transaction().await.unwrap();
    let lock = "LOCK TABLE checkpoints IN ROW EXCLUSIVE MODE";
    writer.batch_execute(lock).await.unwrap();
    let rows = Archive::of(&world).rows(FIRST..FIRST + 9);
    let save = async {
      until_waiting(store.pool(), 1).await;
      store.save(&rows, piece(FIRST, FIRST + 8, FIRST + 8)).await
    };
    let (forgotten, saved, ()) = tokio::join!(forget(store.pool(), &index.0, true), save, async {
      until_waiting(store.pool(), 2).await;
      writer.commit().await.unwrap();
    });
    forgotten.unwrap();
    assert!(
      matches!(saved, Err(Error::StoredBefore { .. })),
      "{saved:?}"
    );
    let left = state(store.pool()).await;
    assert_eq!(left, without_weeks(&all, &world, OLD_WEEKS));
  })
  .await;
}

type Counts = BTreeMap<(i64, u8, String), [i64; 4]>;

fn counts_of(world: &[Happened]) -> Counts {
  let mut out = Counts::new();
  for event in world.iter().filter(|event| event.is_stored()) {
    let at = closes(event.ledger);
    let key = (at / 3600 * 3600, event.contract, event.function.to_owned());
    let [calls, fees, first, last] = out.entry(key).or_insert([0, 0, i64::MAX, 0]);
    *calls += 1;
    *fees += event.fee;
    *first = at.min(*first);
    *last = at.max(*last);
  }
  out
}

async fn stored_counts(pool: &Pool) -> Counts {
  let sql = "SELECT extract(epoch FROM hour)::bigint, get_byte(c.contract_id, 0), name, calls::bigint, fees,
      extract(epoch FROM first_called_at)::bigint, extract(epoch FROM last_called_at)::bigint
    FROM contract_hours h JOIN contracts c ON c.id = h.contract_id JOIN functions f ON f.id = h.function";
  let client = pool.get().await.unwrap();
  let rows = client.query(sql, &[]).await.unwrap();
  let rows = rows.iter().map(|row| {
    let contract = u8::try_from(row.get::<_, i32>(1)).unwrap();
    let numbers = [3, 4, 5, 6].map(|column| row.get(column));
    ((row.get(0), contract, row.get(2)), numbers)
  });
  rows.collect()
}

async fn each_is_counted_and_the_new_ones_are_stored(store: &Store, world: &[Happened]) {
  assert_eq!(stored_counts(store.pool()).await, counts_of(world));
  let left = world.iter().filter(|event| event.is_stored());
  let left = left.filter(|event| event.ledger > LAST_OLD);
  let mut left: Vec<String> = left.map(|event| hex(&event.hash)).collect();
  left.sort_unstable();
  let client = store.pool().get().await.unwrap();
  let hashes = "SELECT encode(tx_hash, 'hex') FROM contract_transactions ORDER BY 1";
  let hashes = client.query(hashes, &[]).await.unwrap();
  let hashes: Vec<String> = hashes.iter().map(|row| row.get(0)).collect();
  assert_eq!(hashes, left);
}

#[tokio::test(flavor = "multi_thread")]
async fn while_calls_are_stored_and_deleted_each_is_counted_once() {
  with_store(|store| async move {
    let mut world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let archive = Archive::of(&world);
    let later = LAST + 1..LAST + 301;
    let new: Vec<Happened> = later
      .clone()
      .flat_map(|ledger| (0..4).map(move |place| happened(ledger, place)))
      .collect();
    let newer = Archive::of(&new);
    let follow = async {
      for ledger in later.clone() {
        let rows = newer.rows(ledger..ledger + 1);
        store.save(&rows, Progress::Follow(ledger)).await.unwrap();
      }
    };
    // stores calls again that are there, or were
    let [again, late, ended] = [0, 0, 0].map(AtomicU32::new);
    let count = |number: &AtomicU32| number.fetch_add(1, Ordering::Relaxed);
    let repeat = async {
      for round in 0.. {
        let first = FIRST + u32::try_from(random(round) % u64::from(LAST_OLD - FIRST)).unwrap();
        let rows = archive.rows(first..first + 9);
        match store.save(&rows, piece(first, first + 8, first + 8)).await {
          Ok(()) => count(&again),
          Err(Error::StoredBefore { .. }) => count(&late),
          Err(error) => panic!("{error}"),
        };
        if ended.load(Ordering::Relaxed) > 0 && late.load(Ordering::Relaxed) > 20 {
          break;
        }
      }
    };
    let forget = async {
      while again.load(Ordering::Relaxed) < 10 {
        sleep(Duration::from_millis(1)).await;
      }
      forget(store.pool(), &index.0, true).await.unwrap();
      count(&ended);
    };
    tokio::join!(follow, repeat, forget);
    println!("{again:?} times stored again, {late:?} times refused");

    world.extend(new);
    each_is_counted_and_the_new_ones_are_stored(&store, &world).await;
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_gap_in_the_stored_calls_stays_until_it_is_filled() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let all = state(store.pool()).await;
    let index = index_of(&facts(&world, INDEXED));
    let gap = FIRST + PER_WEEK + 50..FIRST + PER_WEEK + 60;
    let sql = format!(
      "DELETE FROM contract_transactions WHERE ledger >= {} AND ledger < {}; {}",
      gap.start,
      gap.end,
      recount(1)
    );
    run_sql(store.pool(), &sql).await;
    let error = error_of(&store, &index).await;
    assert!(error.contains("0 are stored, the index has"), "{error}");
    assert_eq!(state(store.pool()).await.weeks, all.weeks[1..]);

    let archive = Archive::of(&world);
    let range = Range {
      start: gap.start,
      end: gap.end - 1,
    };
    backfill(&store, &archive, range, 4).await.unwrap();
    forget(store.pool(), &index.0, true).await.unwrap();
    let mut left = state(store.pool()).await;
    left
      .checkpoints
      .retain(|line| !line.starts_with(&range.checkpoint()));
    assert_eq!(left, without_weeks(&all, &world, OLD_WEEKS));
  })
  .await;
}

async fn never_stored(store: &Store, missing: u32) {
  let gap = Range {
    start: FIRST + missing * PER_WEEK,
    end: FIRST + (missing + 1) * PER_WEEK - 1,
  };
  // its first call is alone in its ledger
  let mut world = world();
  world.retain(|event| !(gap.start..gap.start + 9).contains(&event.ledger));
  let ledger = gap.start + 7;
  world.push(Happened {
    what: What::Succeeded,
    contract: 1,
    function: "swap",
    ..happened(ledger, 0)
  });
  let archive = Archive::of(&world);
  let around = [(FIRST, gap.start - 1), (gap.end + 1, LAST)];
  let around = around.map(|(start, end)| Range { start, end });
  for range in around.into_iter().filter(|range| range.start <= range.end) {
    backfill(store, &archive, range, 64).await.unwrap();
  }
  store.save(&[], Progress::Follow(LAST)).await.unwrap();
  let before = state(store.pool()).await;
  let index = index_of(&facts(&world, INDEXED));

  let place = usize::try_from(missing).unwrap();
  let url = url_of(store.pool()).await;
  let lines = said(&program(&url, &index, &[]).output().unwrap());
  let ledgers = format!("ledgers {} to {}, ", gap.start, gap.end + PER_WEEK);
  assert!(lines[place].contains(&ledgers), "{}", lines[place]);
  let error = error_of(store, &index).await;
  let wanted = format!(
    "ledger {ledger}: calls of swap on {}: 0 are stored, the index has 1 that succeeded and 0 that failed",
    Contract([1; 32])
  );
  assert_eq!(error, wanted);
  let left = state(store.pool()).await;
  assert_eq!(left.weeks, before.weeks[place..]);
  let forgotten = store.checkpoint(FORGOTTEN).await.unwrap();
  assert_eq!(forgotten, (missing > 0).then_some(gap.start - 1));

  backfill(store, &archive, gap, 64).await.unwrap();
  forget(store.pool(), &index.0, true).await.unwrap();
  let forgotten = store.checkpoint(FORGOTTEN).await.unwrap();
  assert_eq!(forgotten, Some(LAST_OLD));
  each_is_counted_and_the_new_ones_are_stored(store, &world).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_first_week_that_was_never_stored_is_missed_until_it_is_filled_in() {
  with_store(|store| async move { never_stored(&store, 0).await }).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_later_week_that_was_never_stored_is_missed_until_it_is_filled_in() {
  with_store(|store| async move { never_stored(&store, 3).await }).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_week_in_which_nothing_was_called_is_not_missed() {
  with_store(|store| async move {
    let mut world = world();
    world.retain(|event| week_of(event.ledger) != 2 || !event.is_stored());
    filled(&store, &world).await;
    let all = state(store.pool()).await;
    assert!(!all.weeks.contains(&(START + 2 * WEEK)));
    let index = index_of(&facts(&world, INDEXED));
    forget(store.pool(), &index.0, true).await.unwrap();
    let left = state(store.pool()).await;
    assert_eq!(left, without_weeks(&all, &world, OLD_WEEKS));
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn while_somebody_reads_a_week_for_long_nobody_else_waits_for_long() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let all = state(store.pool()).await;
    let api = api(store.pool(), None);
    let mut other = store.pool().get().await.unwrap();
    let read = format!(
      "SELECT count(*) FROM contract_transactions WHERE {}",
      of_week(0, "ledger_closed_at")
    );
    let too_long = "others were reading the week from 2025-07-31 the whole time, so it stays";
    // one goes on for longer than the program tries, the other one does not
    for (seconds, wanted, gone) in [(60, Err(too_long.to_owned()), 0), (4, Ok(()), OLD_WEEKS)] {
      let reader = other.transaction().await.unwrap();
      reader.query_one(&read, &[]).await.unwrap();
      let ended = AtomicU32::new(0);
      let has_ended = || ended.load(Ordering::Relaxed) > 0;
      let start = Instant::now();
      let work = async {
        let outcome = forget(store.pool(), &index.0, true).await;
        ended.store(1, Ordering::Relaxed);
        outcome.map_err(|error| error.to_string())
      };
      let read_on = async {
        while !has_ended() && start.elapsed() < Duration::from_secs(seconds) {
          sleep(Duration::from_millis(10)).await;
        }
        reader.rollback().await.unwrap();
      };
      let others = async {
        let mut longest = Duration::ZERO;
        while !has_ended() {
          let asked = Instant::now();
          assert_eq!(ask(&api, "/status").await.0, 200);
          longest = longest.max(asked.elapsed());
        }
        longest
      };
      let (outcome, (), longest) = tokio::join!(work, read_on, others);
      assert_eq!(outcome, wanted);
      // without a wait at all this would show nothing
      let expected = Duration::from_secs(1)..Duration::from_secs(5);
      assert!(expected.contains(&longest), "{longest:?}");
      let left = state(store.pool()).await;
      assert_eq!(left, without_weeks(&all, &world, gone));
    }
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_ledger_whose_calls_were_deleted_is_not_stored_again() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let archive = Archive::of(&world);
    // one range is complete, and the other one lacks what comes after the deletion
    let complete = Range {
      start: FIRST + 30,
      end: FIRST + 50,
    };
    backfill(&store, &archive, complete, 8).await.unwrap();
    let started = Range {
      start: LAST_OLD - 9,
      end: LAST_OLD + 9,
    };
    let progress = Progress::Backfill {
      range: started,
      upto: LAST_OLD + 4,
    };
    store.save(&[], progress).await.unwrap();
    forget(store.pool(), &index.0, true).await.unwrap();
    let left = state(store.pool()).await;
    archive.asked.lock().unwrap().clear();
    let refused = async |outcome: Result<()>, ledger: u32| {
      let wanted = format!(
        "ledger {ledger} cannot be stored again, calls up to ledger {LAST_OLD} were deleted"
      );
      assert_eq!(outcome.unwrap_err().to_string(), wanted);
      assert_eq!(state(store.pool()).await, left);
    };
    for ledgers in [
      FIRST..FIRST + 9,
      LAST_OLD - 9..LAST_OLD + 1,
      LAST_OLD - 9..LAST_OLD + 9,
    ] {
      let rows = archive.rows(ledgers.clone());
      let (first, last) = (rows[0].ledger, ledgers.end - 1);
      let outcome = store.save(&rows, piece(ledgers.start, last, last)).await;
      refused(outcome, first).await;
      let outcome = store.save(&rows, Progress::Follow(last)).await;
      refused(outcome, first).await;
    }
    // also when none of them has a call
    let outcome = store.save(&[], piece(FIRST, LAST_OLD, LAST_OLD)).await;
    refused(outcome, LAST_OLD).await;

    let within = Duration::from_secs(4); // an error of another kind is tried again after five
    let first_call = |from: u32| {
      let mut ledgers = world
        .iter()
        .filter(|event| event.is_stored() && event.ledger >= from);
      ledgers.next().unwrap().ledger
    };
    let ranges = [(FIRST, FIRST + 20), (LAST_OLD - 5, LAST_OLD + 5)];
    let ranges = ranges.map(|(start, end)| Range { start, end });
    for range in ranges.into_iter().chain([complete]) {
      let work = backfill(&store, &archive, range, 4);
      refused(timeout(within, work).await.unwrap(), range.start).await;
    }
    let asked = || Vec::from_iter(std::mem::take(&mut *archive.asked.lock().unwrap()));
    assert_eq!(asked(), Vec::<u32>::new());
    backfill(&store, &archive, started, 8).await.unwrap();
    assert_eq!(asked(), Vec::from_iter(LAST_OLD + 5..LAST_OLD + 10));
    let later = Range {
      start: LAST_OLD + 1,
      end: LAST_OLD + 40,
    };
    backfill(&store, &archive, later, 8).await.unwrap();
    let now = state(store.pool()).await;
    let stored = |state: &State| {
      (
        state.calls.clone(),
        state.counts.clone(),
        state.weeks.clone(),
      )
    };
    assert_eq!(stored(&now), stored(&left));

    run_sql(
      store.pool(),
      "DELETE FROM checkpoints WHERE name = 'worker'",
    )
    .await;
    let mut source = Source::new(archive, Vec::<Archive>::new(), Timestamp::now);
    let work = follow(&store, &mut source, Some(first_call(FIRST)));
    let error = timeout(within, work).await.unwrap().unwrap_err();
    assert!(matches!(error, Error::StoredBefore { .. }), "{error}");
    assert_eq!(stored(&state(store.pool()).await), stored(&left));
  })
  .await;
}

/// Deletes all that can go as soon as somebody asks for a ledger.
struct Forgetting<'a> {
  archive: Archive,
  store: &'a Store,
  index: &'a Folder,
  once: OnceCell<()>,
}

impl Fetch for Forgetting<'_> {
  async fn fetch(&self, sequence: u32) -> Result<CheckedLedger> {
    let forget = async || {
      forget(self.store.pool(), &self.index.0, true)
        .await
        .unwrap()
    };
    self.once.get_or_init(forget).await;
    self.archive.fetch(sequence).await
  }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_backfill_ends_when_its_ledgers_are_deleted_in_the_meantime() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let archive = Forgetting {
      archive: Archive::of(&world),
      store: &store,
      index: &index,
      once: OnceCell::new(),
    };
    let range = Range {
      start: FIRST + 7,
      end: LAST_OLD + 9,
    };
    let work = backfill(&store, &archive, range, 8);
    let within = Duration::from_secs(4); // an error of another kind is tried again after five
    let error = timeout(within, work).await.unwrap().unwrap_err();
    assert!(matches!(error, Error::StoredBefore { .. }), "{error}");
    let left = state(store.pool()).await;
    assert_eq!(left.checkpoints.len(), 3, "{:?}", left.checkpoints);
    let stored = world
      .iter()
      .filter(|event| event.is_stored() && event.ledger > LAST_OLD);
    assert_eq!(left.calls.len(), stored.count());
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_check_does_not_call_deleted_calls_different() {
  with_store(|store| async move {
    let world = world();
    filled(&store, &world).await;
    let index = index_of(&facts(&world, INDEXED));
    let archive = Forgetting {
      archive: Archive::of(&world),
      store: &store,
      index: &index,
      once: OnceCell::new(),
    };
    check(&store, &archive, FIRST, 500, 3).await.unwrap();
    let asked = |archive: &Archive| std::mem::take(&mut *archive.asked.lock().unwrap());
    let is_old = |ledger: &&u32| **ledger <= LAST_OLD;
    assert!(asked(&archive.archive).iter().filter(is_old).count() > 300);

    // from now on it does not even look at them
    let archive = archive.archive;
    check(&store, &archive, FIRST, 500, 3).await.unwrap();
    let ledgers = asked(&archive);
    assert_eq!(ledgers.len(), 500);
    assert_eq!(ledgers.iter().filter(is_old).count(), 0);

    // and it still finds what is wrong with the others
    let call = world
      .iter()
      .rfind(|event| event.is_stored() && event.ledger < LAST)
      .unwrap();
    let own = format!("tx_hash = '\\x{}'", hex(&call.hash));
    let sql = format!("UPDATE contract_transactions SET fee_charged = fee_charged + 1 WHERE {own}");
    run_sql(store.pool(), &sql).await;
    let error = check(&store, &archive, FIRST, 1000, 3).await.unwrap_err();
    assert_eq!(error.to_string(), "the index differs from the archive");
  })
  .await;
}
