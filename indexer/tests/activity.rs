#![allow(
  clippy::unwrap_used,
  clippy::expect_used,
  clippy::panic,
  clippy::indexing_slicing,
  clippy::arithmetic_side_effects
)]

mod stored;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use axum::http::header::{ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL};
use deadpool_postgres::{Object, Pool};
use jiff::Timestamp;
use proptest::prelude::*;
use serde_json::{Value, json};
use soroscan_indexer::activity::{Activities, Period};
use soroscan_indexer::api::routes;
use soroscan_indexer::icons::Icons;
use soroscan_indexer::server::{Limits, serve};
use soroscan_indexer::store::{Progress, Row, Store};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, Instant};
use stellar_strkey::Contract;
use stored::{compress, piece, row, with_database, with_store};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::Handle;
use tokio::time::{sleep, timeout};
use tokio_postgres::error::SqlState;
use tower::ServiceExt;

const FIRST_MIGRATION: &str = include_str!("../migrations/0001_init.sql");
const COUNTS_MIGRATION: &str = include_str!("../migrations/0002_contract_hours.sql");
const DETAILS_MIGRATION: &str = include_str!("../migrations/0004_fees_and_times.sql");

// ledgers that close at the start of an hour and at the start of a chunk
const FULL_HOUR: u32 = 240;
const NEXT_CHUNK: u32 = 93_120;

#[derive(Debug, PartialEq, Eq)]
struct Counted {
  calls: i64,
  fees: i64,
  first: Timestamp,
  last: Timestamp,
}

// by hour, contract and function
type Counts = BTreeMap<(i64, Vec<u8>, String), Counted>;

async fn counts(pool: &Pool) -> Counts {
  let client = pool.get().await.unwrap();
  let sql = "SELECT extract(epoch FROM h.hour)::bigint, c.contract_id, f.name,
      h.calls, h.fees, h.first_called_at, h.last_called_at
    FROM contract_hours h
    LEFT JOIN contracts c ON c.id = h.contract_id
    LEFT JOIN functions f ON f.id = h.function";
  let rows = client.query(sql, &[]).await.unwrap();
  let counted = |row: &tokio_postgres::Row| Counted {
    calls: row.get(3),
    fees: row.get(4),
    first: row.get(5),
    last: row.get(6),
  };
  rows
    .iter()
    .map(|row| ((row.get(0), row.get(1), row.get(2)), counted(row)))
    .collect()
}

fn counts_by_hand(calls: &[Row]) -> Counts {
  let mut seen = BTreeSet::new();
  let mut own: BTreeMap<_, Vec<&Row>> = BTreeMap::new();
  for call in calls {
    if seen.insert(call.tx_hash) {
      let hour = call.closed_at.as_second() / 3600 * 3600;
      let key = (hour, call.contract.to_vec(), call.function.clone());
      own.entry(key).or_default().push(call);
    }
  }
  let counted = |calls: Vec<&Row>| Counted {
    calls: calls.len().try_into().unwrap(),
    fees: calls.iter().map(|call| call.fee_charged).sum(),
    first: calls.iter().map(|call| call.closed_at).min().unwrap(),
    last: calls.iter().map(|call| call.closed_at).max().unwrap(),
  };
  own
    .into_iter()
    .map(|(key, calls)| (key, counted(calls)))
    .collect()
}

fn call(ledger: u32, hash: u8, contract: u8, function: u8) -> Row {
  Row {
    contract: [contract; 32],
    fee_charged: i64::from(ledger) * 1000 + i64::from(hash),
    ..row(ledger, hash, &format!("f{function}"), json!([]))
  }
}

#[derive(Debug, Clone)]
enum Step {
  Follow { from: usize, calls: usize },
  Backfill { from: usize, calls: usize },
  Compress,
}

#[test]
fn every_commit_leaves_exact_counts() {
  let runtime = tokio::runtime::Runtime::new().unwrap();
  let ledger = prop_oneof![
    1..12_u32,
    FULL_HOUR - 3..FULL_HOUR + 3,
    NEXT_CHUNK - 3..NEXT_CHUNK + 3,
    1..400_000_u32,
  ];
  let calls = prop::collection::btree_map((ledger, 0..6_u8), (0..4_u8, 0..3_u8), 1..80);
  let part = (0..80_usize, 1..90_usize);
  let step = prop_oneof![
    3 => part.clone().prop_map(|(from, calls)| Step::Follow { from, calls }),
    3 => part.prop_map(|(from, calls)| Step::Backfill { from, calls }),
    2 => Just(Step::Compress),
  ];
  let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig::with_cases(24));
  runner
    .run(
      &(calls, prop::collection::vec(step, 1..12)),
      |(calls, steps)| {
        runtime.block_on(with_store(|store| async move {
          let calls: Vec<Row> = calls
            .iter()
            .map(|((ledger, hash), (contract, function))| {
              call(*ledger, *hash, *contract, *function)
            })
            .collect();
          // goes round, so that a batch may hold the same call twice
          let batch = |from, size| calls.iter().cycle().skip(from).take(size).cloned();
          let mut saved = Vec::new();
          for step in steps {
            let (batch, progress) = match step {
              Step::Follow { from, calls } => (batch(from, calls), Progress::Follow(1)),
              Step::Backfill { from, calls } => (batch(from, calls), piece(5, 9, 9)),
              Step::Compress => {
                compress(store.pool()).await;
                continue;
              }
            };
            let batch: Vec<Row> = batch.collect();
            store.save(&batch, progress).await.unwrap();
            saved.extend(batch);
            assert_eq!(counts(store.pool()).await, counts_by_hand(&saved));
          }
        }));
        Ok(())
      },
    )
    .unwrap();
}

#[tokio::test]
async fn a_compressed_chunk_counts_only_what_is_new_in_it() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..3000_u32)
      .map(|ledger| call(ledger, 1, ledger.to_le_bytes()[0] % 5, 1))
      .collect();
    let (old, new) = calls.split_at(2000);
    store.save(old, Progress::Follow(1999)).await.unwrap();
    compress(store.pool()).await;
    let client = store.pool().get().await.unwrap();
    let sql = "SELECT count(*) FROM timescaledb_information.chunks WHERE is_compressed";
    let compressed: i64 = client.query_one(sql, &[]).await.unwrap().get(0);
    assert_eq!(compressed, 1);

    let mixed: Vec<Row> = old[500..].iter().chain(&new[..500]).cloned().collect();
    for batch in [&mixed[..], &mixed[..], &calls[..], &calls[..]] {
      store.save(batch, Progress::Follow(1)).await.unwrap();
      let saved = if batch.len() == calls.len() {
        &calls[..]
      } else {
        &calls[..2500]
      };
      assert_eq!(counts(store.pool()).await, counts_by_hand(saved));
    }
  })
  .await;
}

async fn waiting_for_a_lock(client: &Object) -> i64 {
  let sql = "SELECT count(*) FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock' AND backend_type = 'client backend'";
  client.query_one(sql, &[]).await.unwrap().get(0)
}

// two writers that take the same counts in different orders can end up waiting
// for each other
#[tokio::test]
async fn a_writer_takes_the_counts_in_their_order() {
  with_store(|store| async move {
    let calls = |hash: u8| -> Vec<Row> {
      (0..60_u32)
        .map(|place| {
          let [mixed, ..] = (place * 37 % 60).to_le_bytes();
          let hour = u32::from(mixed % 2) * 720;
          call(1 + hour, hash * 60 + mixed, mixed / 2 % 10, mixed / 20)
        })
        .collect()
    };
    store.save(&calls(0), piece(1, 9, 9)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    let sql = "SELECT hour, contract_id, function FROM contract_hours ORDER BY 1, 2, 3";
    let counts = |rows: Vec<tokio_postgres::Row>| -> Vec<(Timestamp, i32, i32)> {
      let count = |row: &tokio_postgres::Row| (row.get(0), row.get(1), row.get(2));
      rows.iter().map(count).collect()
    };
    let all = counts(client.query(sql, &[]).await.unwrap());
    assert_eq!(all.len(), 60);

    for (hash, held) in [(1, 0), (2, 25), (3, 59)] {
      let mut holder = store.pool().get().await.unwrap();
      let hold = holder.transaction().await.unwrap();
      let (hour, contract, function) = all[held];
      let one = "SELECT 1 FROM contract_hours WHERE hour = $1 AND contract_id = $2 AND function = $3 FOR UPDATE";
      hold
        .execute(one, &[&hour, &contract, &function])
        .await
        .unwrap();
      let (writer, calls) = (store.clone(), calls(hash));
      let writer = tokio::spawn(async move { writer.save(&calls, piece(1, 9, 9)).await });
      while waiting_for_a_lock(&client).await == 0 {
        assert!(!writer.is_finished(), "nothing held the writer");
      }
      let free = format!("{sql} FOR UPDATE SKIP LOCKED");
      let free = counts(client.query(&free, &[]).await.unwrap());
      assert_eq!(free, all[held + 1..]);
      hold.commit().await.unwrap();
      writer.await.unwrap().unwrap();
    }
  })
  .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn writers_at_the_same_time_leave_exact_counts() {
  with_store(|store| async move {
    let mut saved = Vec::new();
    for round in 0..12_u32 {
      // a few hours, contracts and functions, so that every writer wants every count
      let calls = |hashes: Range<u8>| -> Vec<Row> {
        let ledgers = (round * 2000..round * 2000 + 1500).step_by(10);
        ledgers
          .flat_map(|ledger| hashes.clone().map(move |hash| (ledger, hash)))
          .map(|(ledger, hash)| {
            let mix = ledger.wrapping_mul(2_654_435_761).to_be_bytes()[0];
            let mix = mix.wrapping_add(hash.wrapping_mul(41));
            call(ledger, hash, mix % 13, mix % 3)
          })
          .collect()
      };
      if round % 3 == 2 {
        let early = calls(0..2);
        store.save(&early, piece(1, 9, 9)).await.unwrap();
        compress(store.pool()).await;
      }
      let writers = [(10, 7_usize), (20, 60), (30, 191), (40, 900)].map(|(own, size)| {
        let mut calls = [calls(0..4), calls(own..own + 3)].concat();
        calls.sort_by_key(|call| call.ledger);
        saved.extend_from_slice(&calls);
        let store = store.clone();
        tokio::spawn(async move {
          for batch in calls.chunks(size) {
            let mut batch = batch.to_vec();
            if size % 2 == 0 {
              batch.reverse();
            }
            store.save(&batch, piece(1, 9, 9)).await.unwrap();
          }
        })
      });
      for writer in writers {
        writer.await.unwrap();
      }
      assert_eq!(counts(store.pool()).await, counts_by_hand(&saved));
    }
  })
  .await;
}

// an index as it was when only the first migration existed
async fn with_uncounted_index<F: Future<Output = ()>>(test: impl FnOnce(Store) -> F) {
  with_database(|pool| async {
    let client = pool.get().await.unwrap();
    client.batch_execute(FIRST_MIGRATION).await.unwrap();
    let recorded = "CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO schema_migrations (name) VALUES ('0001_init.sql')";
    client.batch_execute(recorded).await.unwrap();
    drop(client);
    test(Store::new(pool)).await;
  })
  .await;
}

async fn store_uncounted(client: &impl deadpool_postgres::GenericClient, calls: &[Row]) {
  for call in calls {
    let sql = "WITH c AS (INSERT INTO contracts (contract_id) VALUES ($1) ON CONFLICT (contract_id) DO UPDATE SET contract_id = EXCLUDED.contract_id RETURNING id),
        f AS (INSERT INTO functions (name) VALUES ($2) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id)
      INSERT INTO contract_transactions (contract_id, tx_hash, ledger, ledger_closed_at, function, args, fee_charged)
      SELECT c.id, $3, $4, $5, f.id, '[]', $6 FROM c, f";
    let (contract, hash) = (call.contract.as_slice(), call.tx_hash.as_slice());
    let ledger = i32::try_from(call.ledger).unwrap();
    client
      .execute(
        sql,
        &[
          &contract,
          &call.function,
          &hash,
          &ledger,
          &call.closed_at,
          &call.fee_charged,
        ],
      )
      .await
      .unwrap();
  }
}

#[tokio::test]
async fn an_index_from_before_the_counts_is_counted_once() {
  with_uncounted_index(|store| async move {
    let calls: Vec<Row> = (0..240_u32)
      .map(|place| {
        let kind = place.to_le_bytes()[0];
        call(place * 1777, 1, kind % 7, kind % 3)
      })
      .collect();
    let (stored, open) = calls.split_at(200);
    let mut client = store.pool().get().await.unwrap();
    store_uncounted(&client, &stored[..180]).await;
    compress(store.pool()).await;
    store_uncounted(&client, &stored[180..]).await;

    // a writer that has not finished yet when two programs start
    let writer = client.transaction().await.unwrap();
    store_uncounted(&writer, open).await;
    let finish = async {
      sleep(Duration::from_millis(500)).await;
      writer.commit().await.unwrap();
    };
    let (first, second, ()) = tokio::join!(store.migrate(), store.migrate(), finish);
    first.and(second).unwrap();
    assert_eq!(counts(store.pool()).await, counts_by_hand(&calls));

    store.migrate().await.unwrap();
    store.save(&calls, Progress::Follow(1)).await.unwrap();
    assert_eq!(counts(store.pool()).await, counts_by_hand(&calls));
  })
  .await;
}

#[tokio::test]
async fn writers_wait_while_the_index_is_counted_and_readers_go_on() {
  with_uncounted_index(|store| async move {
    let calls = [call(1, 1, 1, 1), call(2, 1, 1, 1)];
    let mut client = store.pool().get().await.unwrap();
    store_uncounted(&client, &calls[..1]).await;
    let counting = client.transaction().await.unwrap();
    counting.batch_execute(COUNTS_MIGRATION).await.unwrap();

    let other = store.pool().get().await.unwrap();
    let limit = "SET lock_timeout = '300ms'";
    other.batch_execute(limit).await.unwrap();
    let write = "INSERT INTO contract_transactions (contract_id, tx_hash, ledger, ledger_closed_at, function, fee_charged)
      VALUES (1, '\\x01', 3, '2026-12-11T15:00:00Z', 1, 1)";
    let error = other.execute(write, &[]).await.unwrap_err();
    assert_eq!(error.code(), Some(&SqlState::LOCK_NOT_AVAILABLE));
    let read = "SELECT count(*) FROM contract_transactions";
    let readable: i64 = other.query_one(read, &[]).await.unwrap().get(0);
    assert_eq!(readable, 1);
    counting.commit().await.unwrap();
    let counted = "SELECT sum(calls)::bigint FROM contract_hours";
    let counted: i64 = other.query_one(counted, &[]).await.unwrap().get(0);
    assert_eq!(counted, 1);
  })
  .await;
}

#[tokio::test]
async fn every_chunk_is_counted_with_a_plan_of_its_own() {
  with_uncounted_index(|store| async move {
    let mut client = store.pool().get().await.unwrap();
    let plans = "SHOW plan_cache_mode";
    let counting = client.transaction().await.unwrap();
    let (before, _) = COUNTS_MIGRATION.split_once("DO $$").unwrap();
    counting.batch_execute(before).await.unwrap();
    let set: String = counting.query_one(plans, &[]).await.unwrap().get(0);
    assert_eq!(set, "force_custom_plan");
    counting.commit().await.unwrap();
    let left: String = client.query_one(plans, &[]).await.unwrap().get(0);
    assert_eq!(left, "auto", "the connection serves others afterwards");
  })
  .await;
}

#[tokio::test]
async fn a_count_ends_with_the_program_that_asked_for_it() {
  with_uncounted_index(|store| async move {
    let mut client = store.pool().get().await.unwrap();
    let writer = client.transaction().await.unwrap();
    store_uncounted(&writer, &[call(1, 1, 1, 1)]).await;

    let program = Object::take(store.pool().get().await.unwrap());
    let sql = format!("BEGIN; {COUNTS_MIGRATION}");
    let counting = timeout(Duration::from_secs(1), program.batch_execute(&sql)).await;
    assert!(counting.is_err(), "it did not wait for the writer");
    let other = store.pool().get().await.unwrap();
    assert_eq!(waiting_for_a_lock(&other).await, 1);
    drop(program);
    let dropped = Instant::now();
    while waiting_for_a_lock(&other).await > 0 {
      let waited = dropped.elapsed();
      assert!(waited < Duration::from_secs(10), "it goes on for nobody");
      sleep(Duration::from_millis(100)).await;
    }
  })
  .await;
}

// an index that has counted `calls`, as it was before it knew their fees and times
async fn with_plain_counts<F: Future<Output = ()>>(calls: &[Row], test: impl FnOnce(Store) -> F) {
  with_uncounted_index(|store| async move {
    let client = store.pool().get().await.unwrap();
    let (compressed, open) = calls.split_at(calls.len() / 2);
    store_uncounted(&client, compressed).await;
    compress(store.pool()).await;
    store_uncounted(&client, open).await;
    let later = include_str!("../migrations/0003_post_quantum.sql");
    let recorded = "INSERT INTO schema_migrations (name) VALUES ('0002_contract_hours.sql'), ('0003_post_quantum.sql')";
    let sql = format!("BEGIN; {COUNTS_MIGRATION}; {later}; {recorded}; COMMIT");
    client.batch_execute(&sql).await.unwrap();
    drop(client);
    test(store).await;
  })
  .await;
}

fn calls_of_some_weeks() -> Vec<Row> {
  let kind = |place: u32| place.wrapping_mul(2_654_435_761).to_be_bytes()[0];
  (0..400_u32)
    .map(|place| call(place * 997, 1, kind(place) % 7, kind(place) % 3))
    .collect()
}

#[tokio::test]
async fn counts_from_before_the_fees_and_times_get_them() {
  let calls = calls_of_some_weeks();
  with_plain_counts(&calls.clone(), |store| async move {
    let (first, second) = tokio::join!(store.migrate(), store.migrate());
    first.and(second).unwrap();
    assert_eq!(counts(store.pool()).await, counts_by_hand(&calls));

    let later = [call(1, 2, 1, 1), call(400_000, 1, 1, 1)];
    store.save(&later, Progress::Follow(1)).await.unwrap();
    let all = [&calls[..], &later].concat();
    assert_eq!(counts(store.pool()).await, counts_by_hand(&all));
  })
  .await;
}

#[tokio::test]
async fn a_count_without_its_calls_gets_no_fees_and_times() {
  with_plain_counts(&calls_of_some_weeks(), |store| async move {
    let client = store.pool().get().await.unwrap();
    let damage =
      "INSERT INTO contract_hours SELECT hour, contract_id, 99, 1 FROM contract_hours LIMIT 1";
    client.batch_execute(damage).await.unwrap();
    let error = store.migrate().await.unwrap_err().to_string();
    assert!(error.contains("contains null values"), "{error}");
    let left =
      "SELECT count(*) FROM information_schema.columns WHERE table_name = 'contract_hours'";
    let columns: i64 = client.query_one(left, &[]).await.unwrap().get(0);
    assert_eq!(columns, 4);
  })
  .await;
}

#[tokio::test]
async fn counts_can_be_read_while_their_fees_and_times_are_added_up() {
  with_plain_counts(&calls_of_some_weeks(), |store| async move {
    let (reading, writing) = DETAILS_MIGRATION.split_once("ALTER TABLE").unwrap();
    let mut client = store.pool().get().await.unwrap();
    let adding = client.transaction().await.unwrap();
    adding.batch_execute(reading).await.unwrap();

    let other = store.pool().get().await.unwrap();
    let limit = "SET lock_timeout = '300ms'";
    other.batch_execute(limit).await.unwrap();
    let read = "SELECT sum(calls)::bigint FROM contract_hours";
    let counted: i64 = other.query_one(read, &[]).await.unwrap().get(0);
    assert_eq!(counted, 400);
    let write = "INSERT INTO contract_transactions (contract_id, tx_hash, ledger, ledger_closed_at, function, fee_charged)
      VALUES (1, '\\x01', 3, '2026-12-11T15:00:00Z', 1, 1)";
    let error = other.execute(write, &[]).await.unwrap_err();
    assert_eq!(error.code(), Some(&SqlState::LOCK_NOT_AVAILABLE));

    let writing = format!("ALTER TABLE{writing}");
    adding.batch_execute(&writing).await.unwrap();
    adding.commit().await.unwrap();
    assert_eq!(
      counts(store.pool()).await,
      counts_by_hand(&calls_of_some_weeks())
    );
    let plans: String = client
      .query_one("SHOW plan_cache_mode", &[])
      .await
      .unwrap()
      .get(0);
    assert_eq!(plans, "auto", "the connection serves others afterwards");
  })
  .await;
}

// each period with the seconds of a step, the number of steps, and what its
// end is rounded down to
const PERIODS: [(Period, i64, i64, i64); 4] = [
  (Period::Day, 3600, 24, 3600),
  (Period::Week, 86_400, 7, 86_400),
  (Period::Month, 86_400, 30, 86_400),
  (Period::Year, 604_800, 52, 86_400),
];

// the order in which contracts and functions were indexed
struct Indexed {
  contracts: HashMap<Vec<u8>, i32>,
  functions: HashMap<String, i32>,
}

async fn indexed(pool: &Pool) -> Indexed {
  let client = pool.get().await.unwrap();
  let contracts = client.query("SELECT contract_id, id FROM contracts", &[]);
  let functions = client.query("SELECT name, id FROM functions", &[]);
  Indexed {
    contracts: contracts
      .await
      .unwrap()
      .iter()
      .map(|row| (row.get(0), row.get(1)))
      .collect(),
    functions: functions
      .await
      .unwrap()
      .iter()
      .map(|row| (row.get(0), row.get(1)))
      .collect(),
  }
}

struct Entry {
  json: Value,
  calls: usize,
  before: usize,
  is_new: bool,
}

fn text(second: i64) -> String {
  let moment = Timestamp::from_second(second).unwrap();
  moment.strftime("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// the answer read literally: every number is counted from the single calls.
// `calls` is all that is stored, each call once
fn by_hand(
  calls: &[Row],
  indexed: &Indexed,
  period: (Period, i64, i64, i64),
  reached: Timestamp,
) -> Value {
  let (_, step, steps, unit) = period;
  let to = reached.as_second() / unit * unit;
  let from = to - step * steps;
  let before = from - step * steps;
  let oldest = calls.iter().map(|call| call.closed_at.as_second()).min();
  let reaches = oldest.unwrap() < before; // a later start may have missed calls
  let number = |count: usize| reaches.then_some(count);

  let mut contracts: BTreeMap<i32, Vec<&Row>> = BTreeMap::new();
  for call in calls {
    let id = indexed.contracts[call.contract.as_slice()];
    contracts.entry(id).or_default().push(call);
  }
  let mut whole = vec![0; usize::try_from(steps).unwrap()];
  let mut whole_before = 0;
  let mut entries = Vec::new();
  for calls in contracts.values() {
    let seconds = || calls.iter().map(|call| call.closed_at.as_second());
    let calls_before = seconds()
      .filter(|second| (before..from).contains(second))
      .count();
    whole_before += calls_before;
    let mut own = vec![0; whole.len()];
    for second in seconds().filter(|second| (from..to).contains(second)) {
      let place = usize::try_from((second - from) / step).unwrap();
      own[place] += 1;
      whole[place] += 1;
    }
    let total: usize = own.iter().sum();
    let told_by = if total > 0 { from..to } else { before..from };
    let mut functions: BTreeMap<i32, (usize, &str)> = BTreeMap::new();
    for call in calls {
      if told_by.contains(&call.closed_at.as_second()) {
        let id = indexed.functions[&call.function];
        functions.entry(id).or_insert((0, &call.function)).0 += 1;
      }
    }
    if functions.is_empty() {
      continue;
    }
    let mut functions: Vec<(usize, &str)> = functions.into_values().collect();
    functions.sort_by_key(|(calls, _)| Reverse(*calls)); // equal ones stay in the order they were indexed
    let first = seconds().min().unwrap();
    let mut json = json!({
      "contract": format!("{}", Contract(calls[0].contract)),
      "function": functions[0].1,
      "calls": total,
      "calls_before": number(calls_before),
      "steps": own,
    });
    if first >= from {
      json["first_called_at"] = json!(text(first));
    }
    entries.push(Entry {
      json,
      calls: total,
      before: calls_before,
      is_new: first >= from,
    });
  }

  let list = |wanted: &dyn Fn(&&Entry) -> bool, size: &dyn Fn(&Entry) -> usize, longest| {
    let mut found: Vec<&Entry> = entries.iter().filter(wanted).collect();
    found.sort_by_key(|entry| Reverse(size(entry)));
    found.truncate(longest);
    found
      .iter()
      .map(|entry| entry.json.clone())
      .collect::<Vec<_>>()
  };
  let called = |entry: &&Entry| entry.calls > 0;
  let rises = |entry: &&Entry| reaches && !entry.is_new && entry.calls > entry.before;
  let falls = |entry: &&Entry| reaches && entry.calls < entry.before;
  json!({
    "from": text(from),
    "to": text(to),
    "step_seconds": step,
    "calls": whole.iter().sum::<usize>(),
    "calls_before": number(whole_before),
    "contracts": entries.iter().filter(called).count(),
    "new_contracts": entries.iter().filter(|entry| entry.is_new).count(),
    "steps": whole,
    "busiest": list(&called, &|entry| entry.calls, 100),
    "rising": list(&rises, &|entry| entry.calls - entry.before, 50),
    "new": list(&|entry| entry.is_new, &|entry| entry.calls, 50),
    "falling": list(&falls, &|entry| entry.before - entry.calls, 50),
  })
}

async fn answer(kept: &Activities, pool: &Pool, period: Period) -> Value {
  let activity = kept.of(pool, period).await.unwrap().unwrap();
  serde_json::to_value(&*activity).unwrap()
}

async fn check_answers(kept: &Activities, pool: &Pool, calls: &[Row], reached: Timestamp) {
  let indexed = indexed(pool).await;
  for period in PERIODS {
    let wanted = by_hand(calls, &indexed, period, reached);
    assert_eq!(answer(kept, pool, period.0).await, wanted, "{:?}", period.0);
  }
}

fn address(contract: u8) -> String {
  format!("{}", Contract([contract; 32]))
}

fn asking(period: &str, contracts: &[String]) -> String {
  let contracts = contracts.join(",");
  format!("/contracts/counts?period={period}&contracts={contracts}")
}

// the counts of certain contracts read just as literally, one after the other
fn asked_by_hand(
  calls: &[Row],
  indexed: &Indexed,
  period: (Period, i64, i64, i64),
  reached: Timestamp,
  asked: &[u8],
) -> Value {
  let (_, step, steps, unit) = period;
  let to = reached.as_second() / unit * unit;
  let from = to - step * steps;
  let before = from - step * steps;
  let second = |call: &Row| call.closed_at.as_second();
  let reaches = calls.iter().any(|call| second(call) < before);
  let entry = |contract: &u8| {
    let own = || calls.iter().filter(|call| call.contract == [*contract; 32]);
    let within = |start: i64, end: i64| -> Vec<&Row> {
      own()
        .filter(|call| (start..end).contains(&second(call)))
        .collect()
    };
    let (now, earlier) = (within(from, to), within(before, from));
    let step_calls = |place| within(from + place * step, from + (place + 1) * step).len();
    let mut json = json!({
      "contract": address(*contract),
      "calls": now.len(),
      "calls_before": reaches.then_some(earlier.len()),
      "steps": (0..steps).map(step_calls).collect::<Vec<_>>(),
    });
    let told_by = if now.is_empty() { earlier } else { now };
    let top = told_by.iter().min_by_key(|call| {
      let same = told_by
        .iter()
        .filter(|other| other.function == call.function);
      (Reverse(same.count()), indexed.functions[&call.function])
    });
    if let Some(call) = top {
      json["function"] = json!(call.function);
    }
    if let Some(first) = own().map(second).min() {
      json["first_hour"] = json!(text(first / 3600 * 3600));
    }
    json
  };
  let contracts: Vec<Value> = asked.iter().map(entry).collect();
  json!({"from": text(from), "to": text(to), "step_seconds": step, "contracts": contracts})
}

// all but the first call, which the two answers tell in different ways
fn without_first(entries: &Value) -> Vec<Value> {
  let mut entries = entries.as_array().unwrap().clone();
  for entry in &mut entries {
    let fields = entry.as_object_mut().unwrap();
    fields.retain(|name, _| !name.starts_with("first_"));
  }
  entries
}

async fn check_counts(store: &Store, calls: &[Row], reached: Timestamp, asked: &[u8]) {
  let (api, indexed) = (api(store), indexed(store.pool()).await);
  let addresses: Vec<String> = asked.iter().copied().map(address).collect();
  for period in PERIODS {
    let name = format!("{:?}", period.0).to_lowercase();
    let (status, _, counts) = ask(&api, &asking(&name, &addresses)).await;
    let wanted = asked_by_hand(calls, &indexed, period, reached, asked);
    assert_eq!((status, counts), (200, wanted), "{name}");
  }
}

async fn check_listed_contracts(store: &Store) {
  let api = api(store);
  for name in ["day", "week", "month", "year"] {
    let activity = format!("/contracts/activity?period={name}");
    let (_, _, activity) = ask(&api, &activity).await;
    for list in ["busiest", "rising", "new", "falling"] {
      let listed = without_first(&activity[list]);
      let contract = |entry: &Value| entry["contract"].as_str().unwrap().to_owned();
      let addresses: Vec<String> = listed.iter().map(contract).collect();
      if !addresses.is_empty() {
        let (_, _, counts) = ask(&api, &asking(name, &addresses)).await;
        let counted = without_first(&counts["contracts"]);
        assert_eq!(counted, listed, "{list} of the {name}");
      }
    }
  }
}

#[test]
fn every_period_answers_what_the_single_calls_say() {
  const LAST: u32 = 14_000_000; // more than two years of ledgers
  let runtime = tokio::runtime::Runtime::new().unwrap();
  // half of the calls lie in the last two days, the others ever farther back
  let ledger = prop_oneof![
    2 => 0..36_000_u32,
    1 => 0..250_000_u32,
    1 => 0..1_100_000_u32,
    1 => 0..13_900_000_u32,
  ]
  .prop_map(|back| LAST - back);
  let kind = prop_oneof![(0..6_u8, 0..3_u8), (0..200_u8, 0..3_u8)];
  let calls = prop::collection::btree_map((ledger, 0..200_u8), kind, 1..500);
  // the ones called most, or any of them and others that were never called
  let asked = prop_oneof![
    prop::sample::subsequence((0..10).collect::<Vec<u8>>(), 1..=10),
    prop::sample::subsequence((0..=255).collect::<Vec<u8>>(), 1..=100),
  ]
  .prop_shuffle();
  let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig::with_cases(16));
  runner
    .run(
      &(calls, 15..200_usize, 0..50_usize, asked),
      |(calls, size, share, asked)| {
        runtime.block_on(with_store(|store| async move {
          let calls: Vec<Row> = calls
            .iter()
            .map(|((ledger, hash), (contract, function))| {
              call(*ledger, *hash, *contract, *function)
            })
            .collect();
          let (older, newer) = calls.split_at(calls.len() * share / 100);
          let kept = Activities::default();
          let mut saved = Vec::new();
          for batch in newer.chunks(size) {
            let newest = batch.last().unwrap();
            let progress = Progress::Follow(newest.ledger);
            store.save(batch, progress).await.unwrap();
            saved.extend_from_slice(batch);
            let reached = newest.closed_at;
            check_answers(&kept, store.pool(), &saved, reached).await;
            check_answers(&Activities::default(), store.pool(), &saved, reached).await;
            check_counts(&store, &saved, reached, &asked).await;
          }
          let reached = newer.last().unwrap().closed_at;
          store.save(older, piece(1, 9, 9)).await.unwrap();
          saved.extend_from_slice(older);
          check_answers(&Activities::default(), store.pool(), &saved, reached).await;
          check_counts(&store, &saved, reached, &asked).await;
          check_listed_contracts(&store).await;
        }));
        Ok(())
      },
    )
    .unwrap();
}

// more contracts than a list may hold, many of them with the same number of calls
#[tokio::test]
async fn long_lists_end_at_their_limit() {
  with_store(|store| async move {
    let mut calls = Vec::new();
    for contract in 0..250_u8 {
      let place = u32::from(contract);
      let (before, after) = match contract % 4 {
        _ if contract >= 240 => (1, 0),
        0 => (2 + contract % 3, 1),
        2 => (1, 3),
        new => (0, new + 1),
      };
      for hash in 0..after {
        calls.push(call(130_000 + place, hash, contract, hash % 2));
      }
      for hash in 0..before {
        calls.push(call(110_000 - place, hash, contract, hash % 2));
      }
    }
    calls.push(call(1, 1, 0, 0));
    calls.push(call(131_000, 1, 0, 0));
    for batch in calls.chunks(50).rev() {
      store.save(batch, Progress::Follow(131_000)).await.unwrap();
    }
    let kept = Activities::default();
    let reached = calls.last().unwrap().closed_at;
    check_answers(&kept, store.pool(), &calls, reached).await;
    let day = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    assert_eq!((day.contracts, day.new_contracts), (240, 120));
    let lists = [&day.busiest, &day.rising, &day.new, &day.falling].map(Vec::len);
    assert_eq!(lists, [100, 50, 50, 50]);
    let asked: Vec<u8> = (150..250).rev().collect();
    check_counts(&store, &calls, reached, &asked).await;
    check_listed_contracts(&store).await;
  })
  .await;
}

fn at(moment: &str, contract: u8, function: &str) -> Row {
  let closed_at: Timestamp = moment.parse().unwrap();
  let ledger = u32::try_from(closed_at.as_second() - 1_790_000_000).unwrap();
  Row {
    contract: [contract; 32],
    closed_at,
    ..row(ledger, contract, function, json!([]))
  }
}

fn api(store: &Store) -> Router {
  let icons = Icons::new("https://horizon.stellar.org").unwrap();
  routes(store.pool().clone(), icons, None)
}

async fn ask(api: &Router, path: &str) -> (u16, [Option<String>; 2], Value) {
  let request = Request::get(path).body(Body::empty()).unwrap();
  let response = api.clone().oneshot(request).await.unwrap();
  let status = response.status().as_u16();
  let headers = [CACHE_CONTROL, ACCESS_CONTROL_ALLOW_ORIGIN].map(|name| {
    let value = response.headers().get(name);
    value.map(|value| value.to_str().unwrap().to_owned())
  });
  let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
  (status, headers, serde_json::from_slice(&body).unwrap())
}

// at the edges of the day
#[tokio::test]
async fn a_day_ends_with_the_last_full_hour() {
  with_store(|store| async move {
    let api = api(&store);
    let everybody = Some("*".to_owned());
    for path in ["/contracts/activity", "/contracts/busiest"] {
      let (status, headers, body) = ask(&api, path).await;
      assert_eq!((status, headers), (503, [None, everybody.clone()]));
      assert!(body["error"].is_string());
    }

    let (old, gone, quiet, risen, tied, fresh) = (9, 8, 4, 3, 2, 1);
    let calls = [
      at("2027-03-08T12:00:00Z", old, "work"), // the first moment of the day before
      at("2027-03-08T11:59:57Z", gone, "plant"),
      at("2027-03-08T11:59:58Z", gone, "plant"),
      at("2027-03-08T11:59:59Z", risen, "plant"),
      at("2027-03-08T12:00:00Z", gone, "plant"),
      at("2027-03-08T20:00:00Z", gone, "harvest"),
      at("2027-03-09T03:00:00Z", quiet, "swap"),
      at("2027-03-09T11:59:59Z", gone, "harvest"),
      at("2027-03-09T11:59:59Z", old, "work"),
      at("2027-03-09T12:00:00Z", risen, "work"), // the first moment of the day
      at("2027-03-09T12:59:59Z", risen, "plant"),
      at("2027-03-09T13:00:00Z", risen, "plant"),
      at("2027-03-09T13:00:01Z", risen, "work"),
      at("2027-03-10T11:30:00Z", tied, "harvest"),
      at("2027-03-10T11:40:00Z", old, "work"),
      at("2027-03-10T11:59:58Z", fresh, "swap"),
      at("2027-03-10T11:59:59Z", fresh, "swap"),
      at("2027-03-10T12:00:00Z", fresh, "swap"), // in an hour that is not over
      at("2027-03-10T12:00:01Z", gone, "plant"),
      at("2027-03-10T12:34:56Z", old, "work"),
    ];
    for call in &calls {
      let progress = Progress::Follow(call.ledger);
      store.save(std::slice::from_ref(call), progress).await.unwrap();
    }
    let id = |contract: u8| format!("{}", Contract([contract; 32]));
    let steps = |calls: &[(usize, i64)]| {
      let mut steps = vec![0; 24];
      calls.iter().for_each(|(place, calls)| steps[*place] = *calls);
      steps
    };
    // both functions got two calls, and "work" was indexed first
    let risen = json!({"contract": id(risen), "function": "work", "calls": 4, "calls_before": 0, "steps": steps(&[(0, 2), (1, 2)])});
    let fresh = json!({"contract": id(fresh), "function": "swap", "calls": 2, "calls_before": 0, "first_called_at": "2027-03-10T11:59:58Z", "steps": steps(&[(23, 2)])});
    let old = json!({"contract": id(old), "function": "work", "calls": 1, "calls_before": 2, "steps": steps(&[(23, 1)])});
    let tied = json!({"contract": id(tied), "function": "harvest", "calls": 1, "calls_before": 0, "first_called_at": "2027-03-10T11:30:00Z", "steps": steps(&[(23, 1)])});
    let gone = json!({"contract": id(gone), "function": "harvest", "calls": 0, "calls_before": 3, "steps": steps(&[])});
    let quiet = json!({"contract": id(quiet), "function": "swap", "calls": 0, "calls_before": 1, "steps": steps(&[])});
    let wanted = json!({
      "from": "2027-03-09T12:00:00Z",
      "to": "2027-03-10T12:00:00Z",
      "step_seconds": 3600,
      "calls": 8,
      "calls_before": 6,
      "contracts": 4,
      "new_contracts": 2,
      "steps": steps(&[(0, 2), (1, 2), (23, 4)]),
      "busiest": [risen, fresh, old, tied],
      "rising": [risen],
      "new": [fresh, tied],
      "falling": [gone, old, quiet],
    });
    let minute = Some("public, max-age=60".to_owned());
    for path in [
      "/contracts/activity",
      "/contracts/activity?period=day",
      "/contracts/activity?period=",
    ] {
      let (status, headers, body) = ask(&api, path).await;
      assert_eq!((status, &headers), (200, &[minute.clone(), everybody.clone()]));
      assert_eq!(body, wanted, "{path}");
    }
    let (status, headers, body) = ask(&api, "/contracts/busiest").await;
    assert_eq!((status, headers), (200, [minute, everybody.clone()]));
    let busy = |entry: &Value| json!({"contract": entry["contract"], "calls": entry["calls"], "function": entry["function"]});
    let contracts: Vec<Value> = [&risen, &fresh, &old, &tied].map(busy).to_vec();
    assert_eq!(
      body,
      json!({"from": wanted["from"], "to": wanted["to"], "calls": 8, "contracts": contracts})
    );

    let (_, _, week) = ask(&api, "/contracts/activity?period=week").await;
    assert_eq!(week["to"], json!("2027-03-10T00:00:00Z"));
    assert_eq!(week["calls_before"], Value::Null, "the index is too young");
    assert_eq!(week["busiest"][0]["calls_before"], Value::Null);
    assert_eq!([&week["rising"], &week["falling"]], [&json!([]), &json!([])]);

    for period in ["hour", "Day", "days", "1"] {
      let path = format!("/contracts/activity?period={period}");
      let (status, headers, body) = ask(&api, &path).await;
      assert_eq!((status, headers), (400, [None, everybody.clone()]));
      assert!(body["error"].is_string());
    }
  })
  .await;
}

// at the edges of the day, for contracts that are listed and for others
#[tokio::test]
async fn every_contract_that_is_asked_for_is_answered_in_its_place() {
  with_store(|store| async move {
    let api = api(&store);
    let (steady, gone, old, fresh, late, idle, never) = (7, 6, 5, 4, 3, 2, 1);
    let asked = [never, late, steady, old, idle, fresh, gone].map(address);
    let everybody = Some("*".to_owned());
    let (status, headers, body) = ask(&api, &asking("day", &asked)).await;
    assert_eq!((status, headers), (503, [None, everybody.clone()]));
    assert!(body["error"].is_string());

    let calls = [
      at("2027-03-01T07:08:09Z", old, "plant"),
      at("2027-03-08T11:59:59Z", gone, "plant"),
      at("2027-03-08T12:00:00Z", steady, "plant"), // the first moment of the day before
      at("2027-03-08T20:00:00Z", gone, "harvest"),
      at("2027-03-09T11:59:59Z", steady, "plant"),
      at("2027-03-09T12:00:00Z", steady, "work"), // the first moment of the day
      at("2027-03-10T09:30:00Z", fresh, "swap"),
      at("2027-03-10T11:59:59Z", steady, "work"),
      at("2027-03-10T12:00:00Z", steady, "plant"), // in an hour that is not over
      at("2027-03-10T12:34:56Z", late, "swap"),
    ];
    for call in &calls {
      let progress = Progress::Follow(call.ledger);
      store.save(std::slice::from_ref(call), progress).await.unwrap();
    }
    let client = store.pool().get().await.unwrap();
    let without_a_call = "INSERT INTO contracts (contract_id) VALUES ($1)";
    client
      .execute(without_a_call, &[&[idle; 32].as_slice()])
      .await
      .unwrap();
    let steps = |called: &[usize]| {
      let mut steps = vec![0; 24];
      called.iter().for_each(|place| steps[*place] = 1);
      steps
    };
    let wanted = json!({
      "from": "2027-03-09T12:00:00Z",
      "to": "2027-03-10T12:00:00Z",
      "step_seconds": 3600,
      "contracts": [
        {"contract": address(never), "calls": 0, "calls_before": 0, "steps": steps(&[])},
        {"contract": address(late), "calls": 0, "calls_before": 0, "first_hour": "2027-03-10T12:00:00Z", "steps": steps(&[])},
        {"contract": address(steady), "function": "work", "calls": 2, "calls_before": 2, "first_hour": "2027-03-08T12:00:00Z", "steps": steps(&[0, 23])},
        {"contract": address(old), "calls": 0, "calls_before": 0, "first_hour": "2027-03-01T07:00:00Z", "steps": steps(&[])},
        {"contract": address(idle), "calls": 0, "calls_before": 0, "steps": steps(&[])},
        {"contract": address(fresh), "function": "swap", "calls": 1, "calls_before": 0, "first_hour": "2027-03-10T09:00:00Z", "steps": steps(&[21])},
        {"contract": address(gone), "function": "harvest", "calls": 0, "calls_before": 1, "first_hour": "2027-03-08T11:00:00Z", "steps": steps(&[])},
      ],
    });
    for query in [
      format!("period=day&contracts={}", asked.join(",")),
      format!("contracts={}&period=", asked.join("%2C")),
      format!("limit=1&contracts={}&else", asked.join(",")),
    ] {
      let (status, headers, body) = ask(&api, &format!("/contracts/counts?{query}")).await;
      let minute = Some("public, max-age=60".to_owned());
      assert_eq!((status, headers), (200, [minute, everybody.clone()]));
      assert_eq!(body, wanted, "{query}");
    }

    let (_, _, week) = ask(&api, &asking("week", &asked)).await;
    for entry in week["contracts"].as_array().unwrap() {
      let before = entry.get("calls_before");
      assert_eq!(before, Some(&Value::Null), "the index is too young");
    }

    let forget = "DELETE FROM functions WHERE name = 'work'";
    client.batch_execute(forget).await.unwrap();
    let (status, headers, _) = ask(&api, &asking("day", &asked)).await;
    assert_eq!((status, headers), (500, [None, everybody]), "a name is gone");
  })
  .await;
}

#[tokio::test]
async fn the_time_before_is_known_once_the_index_goes_back_beyond_it() {
  with_store(|store| async move {
    let calls = [
      at("2027-03-10T12:00:00Z", 1, "work"),
      at("2027-03-08T12:00:00Z", 1, "work"),
      at("2027-03-08T11:59:59Z", 1, "work"),
    ];
    for (stored, before, fallen) in [(2, None, 0), (3, Some(1), 1)] {
      let progress = Progress::Follow(calls[0].ledger);
      store.save(&calls[..stored], progress).await.unwrap();
      let day = Activities::default().of(store.pool(), Period::Day).await;
      let day = day.unwrap().unwrap();
      assert_eq!((day.calls, day.calls_before), (0, before));
      assert_eq!((day.contracts, day.falling.len()), (0, fallen));
    }
  })
  .await;
}

#[tokio::test]
async fn the_ranking_is_the_top_of_the_day() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..60_u8)
      .flat_map(|contract| {
        let ledger = 500 + u32::from(contract);
        (0..=contract % 9).map(move |hash| call(ledger, hash, contract, 0))
      })
      .chain([call(1000, 1, 0, 0)])
      .collect();
    store.save(&calls, Progress::Follow(1000)).await.unwrap();
    let api = api(&store);
    let (_, _, day) = ask(&api, "/contracts/activity").await;
    let (_, _, ranking) = ask(&api, "/contracts/busiest").await;
    let contracts = ranking["contracts"].as_array().unwrap();
    assert_eq!(
      (day["busiest"].as_array().unwrap().len(), contracts.len()),
      (60, 20)
    );
    for (busy, called) in contracts.iter().zip(day["busiest"].as_array().unwrap()) {
      let keys: Vec<&String> = busy.as_object().unwrap().keys().collect();
      assert_eq!(keys, ["calls", "contract", "function"]);
      assert!(keys.iter().all(|key| busy[*key] == called[*key]));
    }
  })
  .await;
}

#[tokio::test]
async fn calls_beyond_a_gap_do_not_count_yet() {
  with_store(|store| async move {
    let kept = Activities::default();
    assert_eq!(kept.of(store.pool(), Period::Day).await.unwrap(), None);
    let calls: Vec<Row> = (0..50_000)
      .step_by(100)
      .map(|ledger| call(ledger, 1, 1, 1))
      .collect();
    let (before, after) = (&calls[..250], &calls[260..]);
    store.save(before, Progress::Follow(24_999)).await.unwrap();
    store
      .save(after, piece(26_000, 49_999, 49_999))
      .await
      .unwrap();
    let stored = [before, after].concat();
    let reached = before.last().unwrap().closed_at;
    check_answers(&kept, store.pool(), &stored, reached).await;
    let day = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    assert!(day.to <= reached);

    store
      .save(&calls[250..260], piece(25_000, 25_999, 25_999))
      .await
      .unwrap();
    let reached = calls.last().unwrap().closed_at;
    check_answers(&kept, store.pool(), &calls, reached).await;
    let day = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    assert!(day.from > calls[250].closed_at);
  })
  .await;
}

#[tokio::test]
async fn the_first_call_is_found_in_a_compressed_chunk() {
  with_store(|store| async move {
    let calls: Vec<Row> = (NEXT_CHUNK - 900..NEXT_CHUNK + 900)
      .map(|ledger| call(ledger, 1, u8::try_from(ledger % 251).unwrap(), 1))
      .collect();
    let (first, second) = calls.split_at(700);
    store
      .save(second, Progress::Follow(NEXT_CHUNK + 899))
      .await
      .unwrap();
    compress(store.pool()).await;
    store.save(first, piece(1, 9, 9)).await.unwrap();
    let reached = calls.last().unwrap().closed_at;
    check_answers(&Activities::default(), store.pool(), &calls, reached).await;
    compress(store.pool()).await;
    check_answers(&Activities::default(), store.pool(), &calls, reached).await;
  })
  .await;
}

#[tokio::test]
async fn a_count_that_failed_is_not_repeated_at_once() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..1500).map(|ledger| call(ledger, 1, 1, 1)).collect();
    store.save(&calls, Progress::Follow(1499)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    let rename = "ALTER TABLE functions RENAME TO away";
    client.batch_execute(rename).await.unwrap();
    let kept = Activities::default();
    kept.of(store.pool(), Period::Day).await.unwrap_err();

    let rename = "ALTER TABLE away RENAME TO functions";
    client.batch_execute(rename).await.unwrap();
    let error = kept.of(store.pool(), Period::Day).await.unwrap_err();
    assert!(error.to_string().contains("a moment ago"), "{error}");
    let indexed = indexed(store.pool()).await;
    let reached = calls.last().unwrap().closed_at;
    let week = by_hand(&calls, &indexed, PERIODS[1], reached);
    assert_eq!(
      answer(&kept, store.pool(), Period::Week).await,
      week,
      "only the day rests"
    );
    sleep(Duration::from_secs(5)).await;
    check_answers(&kept, store.pool(), &calls, reached).await;
  })
  .await;
}

#[tokio::test]
async fn after_an_error_the_last_answer_is_given() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..3500).map(|ledger| call(ledger, 1, 1, 1)).collect();
    let (first, later) = calls.split_at(1500);
    store.save(first, Progress::Follow(1499)).await.unwrap();
    let both = async |api: &Router| {
      let day = ask(api, "/contracts/activity").await;
      [day, ask(api, "/contracts/busiest").await]
    };
    // one is needed for a count, the other to know how far the index is
    let tables = ["functions", "checkpoints"];
    let running = tables.map(|_| api(&store));
    let mut last = both(&running[0]).await;
    assert_eq!([last[0].0, last[1].0], [200, 200]);
    assert_eq!(both(&running[1]).await, last);

    let client = store.pool().get().await.unwrap();
    for (rows, reached) in later.chunks(1000).zip([2499, 3499]) {
      store.save(rows, Progress::Follow(reached)).await.unwrap();
      for (table, running) in tables.iter().zip(&running) {
        let rename = format!("ALTER TABLE {table} RENAME TO away");
        client.batch_execute(&rename).await.unwrap();
        assert_eq!(both(running).await, last, "without {table}");
        for (status, headers, _) in both(&api(&store)).await {
          assert_eq!((status, &headers[0]), (500, &None), "it has none to give");
        }
        let rename = format!("ALTER TABLE away RENAME TO {table}");
        client.batch_execute(&rename).await.unwrap();
        assert_eq!(both(running).await, last, "it does not rest");
      }

      sleep(Duration::from_secs(5)).await;
      let indexed = indexed(store.pool()).await;
      let reached = rows.last().unwrap().closed_at;
      let wanted = by_hand(&calls, &indexed, PERIODS[0], reached);
      last = both(&running[0]).await;
      assert_eq!((last[0].0, &last[0].2), (200, &wanted));
      assert_eq!(last[1].2["to"], wanted["to"]);
      assert_eq!(both(&running[1]).await, last);
    }

    store.pool().close();
    for running in &running {
      assert_eq!(both(running).await, last, "without the database");
    }
  })
  .await;
}

#[tokio::test]
async fn an_answer_stays_until_the_next_hour() {
  with_store(|store| async move {
    let calls = [
      call(1, 1, 1, 1),
      call(FULL_HOUR + 1, 1, 1, 1),
      call(FULL_HOUR + 700, 1, 1, 1),
    ];
    store.save(&calls[..1], Progress::Follow(1)).await.unwrap();
    let kept = Activities::default();
    let first = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    assert_eq!(first.calls, 0, "its only hour is not over");
    store
      .save(&calls[1..2], Progress::Follow(FULL_HOUR + 1))
      .await
      .unwrap();
    let second = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    assert_eq!(second.calls, 1);
    store
      .save(&calls[2..], Progress::Follow(FULL_HOUR + 700))
      .await
      .unwrap();
    let third = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    assert!(Arc::ptr_eq(&second, &third));
  })
  .await;
}

// nobody can count until this ends, and it begins once no count is running
async fn hold_counts(client: &Object) {
  let sql = "BEGIN; LOCK TABLE contract_hours IN ACCESS EXCLUSIVE MODE";
  client.batch_execute(sql).await.unwrap();
}

async fn until_held(client: &Object, counts: i64) {
  let begin = Instant::now();
  while waiting_for_a_lock(client).await != counts {
    assert!(begin.elapsed() < Duration::from_secs(10), "not {counts}");
    sleep(Duration::from_millis(20)).await;
  }
}

#[tokio::test]
async fn a_slow_period_holds_up_no_other() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..1500).map(|ledger| call(ledger, 1, 1, 1)).collect();
    store.save(&calls, Progress::Follow(1499)).await.unwrap();
    let kept = Activities::default();
    let day = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    let client = store.pool().get().await.unwrap();
    hold_counts(&client).await;

    let year = timeout(Duration::from_secs(2), kept.of(store.pool(), Period::Year));
    let same_day = async {
      sleep(Duration::from_millis(500)).await;
      let begin = Instant::now();
      let again = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
      (again, begin.elapsed())
    };
    let (year, (again, waited)) = tokio::join!(year, same_day);
    assert!(year.is_err(), "the year was not slow");
    assert!(
      Arc::ptr_eq(&day, &again) && waited < Duration::from_secs(1),
      "{waited:?}"
    );
  })
  .await;
}

#[tokio::test]
async fn a_count_is_finished_after_its_client_has_left() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..1500).map(|ledger| call(ledger, 1, 1, 1)).collect();
    store.save(&calls, Progress::Follow(1499)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    hold_counts(&client).await;

    let api = api(&store);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(serve(listener, api.clone(), Limits::default()));
    let path = "/contracts/activity?period=year";
    let request = format!("GET {path} HTTP/1.1\r\nHost: x\r\n\r\n");
    let mut page = TcpStream::connect(address).await.unwrap();
    page.write_all(request.as_bytes()).await.unwrap();
    until_held(&client, 1).await;
    drop(page);
    sleep(Duration::from_millis(500)).await;
    assert_eq!(waiting_for_a_lock(&client).await, 1, "it was given up");

    client.batch_execute("COMMIT").await.unwrap();
    hold_counts(&client).await;
    let next = timeout(Duration::from_secs(5), ask(&api, path)).await;
    let (status, _, year) = next.expect("the result was not kept");
    let indexed = indexed(store.pool()).await;
    let reached = calls.last().unwrap().closed_at;
    let wanted = by_hand(&calls, &indexed, PERIODS[3], reached);
    assert_eq!((status, year), (200, wanted));
  })
  .await;
}

#[tokio::test]
async fn a_count_of_certain_contracts_ends_with_its_client() {
  with_store(|store| async move {
    let calls = [call(1, 1, 1, 1)];
    store.save(&calls, Progress::Follow(1)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    hold_counts(&client).await;

    let (api, path) = (api(&store), asking("day", &[address(1)]));
    let asked = timeout(Duration::from_secs(1), ask(&api, &path)).await;
    assert!(asked.is_err(), "it was not slow");
    until_held(&client, 0).await;
  })
  .await;
}

#[tokio::test]
async fn callers_that_come_and_go_leave_one_count_behind() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..1500).map(|ledger| call(ledger, 1, 1, 1)).collect();
    store.save(&calls, Progress::Follow(1499)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    hold_counts(&client).await;

    let kept = Activities::default();
    let tasks = || Handle::current().metrics().num_alive_tasks();
    let first = tasks();
    let sql = "SELECT array_agg(format('%s %s', pid, query_start) ORDER BY pid) FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND backend_type = 'client backend'";
    let mut counting: Option<Vec<String>> = None;
    for _ in 0..4 {
      let callers = (0..200_u64).map(|caller| {
        let (period, ..) = PERIODS[usize::try_from(caller % 4).unwrap()];
        let patience = Duration::from_millis(caller * 2);
        timeout(patience, kept.of(store.pool(), period))
      });
      let callers = futures_util::future::join_all(callers).await;
      assert!(callers.iter().all(Result::is_err), "a count was not slow");
      until_held(&client, 4).await; // one for each period
      let now: Vec<String> = client.query_one(sql, &[]).await.unwrap().get(0);
      assert_eq!(counting.get_or_insert(now.clone()), &now);
    }
    let left = tasks() - first;
    assert!(left <= 12, "{left} tasks for four counts and eight connections");

    client.batch_execute("COMMIT").await.unwrap();
    hold_counts(&client).await;
    let reached = calls.last().unwrap().closed_at;
    let answers = check_answers(&kept, store.pool(), &calls, reached);
    timeout(Duration::from_secs(5), answers)
      .await
      .expect("a result was not kept");
  })
  .await;
}

#[tokio::test]
async fn a_count_ends_at_its_limit() {
  with_store(|store| async move {
    let calls: Vec<Row> = (0..2500).map(|ledger| call(ledger, 1, 1, 1)).collect();
    let (older, newer) = calls.split_at(1500);
    store.save(older, Progress::Follow(1499)).await.unwrap();
    let kept = Activities::default();
    let last = kept.of(store.pool(), Period::Day).await.unwrap().unwrap();
    store.save(newer, Progress::Follow(2499)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    hold_counts(&client).await;

    let begin = Instant::now();
    let given = timeout(Duration::from_secs(40), kept.of(store.pool(), Period::Day)).await;
    let given = given.expect("it has no limit").unwrap().unwrap();
    let waited = begin.elapsed();
    assert!((24..28).contains(&waited.as_secs()), "{waited:?}");
    assert!(Arc::ptr_eq(&last, &given), "it was counted");
    assert_eq!(waiting_for_a_lock(&client).await, 0);
  })
  .await;
}
