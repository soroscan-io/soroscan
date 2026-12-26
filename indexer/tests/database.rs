#![allow(
  clippy::unwrap_used,
  clippy::panic,
  clippy::indexing_slicing,
  clippy::arithmetic_side_effects
)]

//! Needs TEST_DATABASE_URL, a server where databases may be created. Each test
//! makes its own and drops it.

use axum::body::{Body, to_bytes};
use axum::http::Request;
use deadpool_postgres::{Object, Pool};
use jiff::{SignedDuration, Timestamp};
use proptest::prelude::*;
use serde_json::{Value, json};
use soroscan_indexer::api::routes;
use soroscan_indexer::busiest::{Busiest, Ranking};
use soroscan_indexer::error::{Result, ledger_error};
use soroscan_indexer::icons::Icons;
use soroscan_indexer::lake::{decode, object_key};
use soroscan_indexer::query::{
  Cursor, Filter, StoredCall, freshness, ledger_stats, transactions, transactions_within,
};
use soroscan_indexer::remote::{CheckedLedger, Fetch};
use soroscan_indexer::run::{backfill, check, follow};
use soroscan_indexer::source::Source;
use soroscan_indexer::store::{Progress, Range, Row, Store, WORKER, connect, rows_of, stored_rows};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU32, Ordering};
use std::task::Poll;
use std::time::Duration;
use stellar_strkey::Contract;
use stellar_xdr::{LedgerCloseMeta, ScMap, ScMapEntry, ScSymbol, ScVal};
use tower::ServiceExt;

const CONTRACT: [u8; 32] = [1; 32];
const ADDRESS: &str = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

async fn with_store<F: Future<Output = ()>>(test: impl FnOnce(Store) -> F) {
  static COUNT: AtomicU32 = AtomicU32::new(0);
  let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
    eprintln!("TEST_DATABASE_URL is not set, skipping");
    return;
  };
  let name = format!(
    "soroscan_test_{}_{}",
    std::process::id(),
    COUNT.fetch_add(1, Ordering::Relaxed)
  );
  let admin = connect(&url).unwrap().get().await.unwrap();
  admin
    .batch_execute(&format!("CREATE DATABASE {name}"))
    .await
    .unwrap();
  let (server, options) = url.split_once('?').unwrap_or((&url, ""));
  let server = server.rsplit_once('/').unwrap().0;
  let store = Store::new(connect(&format!("{server}/{name}?{options}")).unwrap());
  let (first, second) = tokio::join!(store.migrate(), store.migrate());
  first.and(second).unwrap();
  store.migrate().await.unwrap();
  test(store).await;
  admin
    .batch_execute(&format!("DROP DATABASE {name} WITH (FORCE)"))
    .await
    .unwrap();
}

fn fixture(sequence: u32) -> LedgerCloseMeta {
  let root = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/");
  let compressed = std::fs::read(format!("{root}{}", object_key(sequence))).unwrap();
  decode(sequence, &compressed).unwrap()
}

fn base() -> Timestamp {
  Timestamp::from_second(1_797_000_000).unwrap()
}

fn row(ledger: u32, hash: u8, function: &str, args: Value) -> Row {
  let mut tx_hash = [hash; 32];
  tx_hash[28..].copy_from_slice(&ledger.to_be_bytes());
  Row {
    contract: CONTRACT,
    tx_hash,
    ledger,
    closed_at: base() + SignedDuration::from_secs(i64::from(ledger) * 5),
    function: function.to_owned(),
    args,
    fee_charged: 100,
  }
}

async fn count(pool: &Pool) -> i64 {
  let client = pool.get().await.unwrap();
  let sql = "SELECT count(*) FROM contract_transactions";
  client.query_one(sql, &[]).await.unwrap().get(0)
}

#[tokio::test]
async fn real_ledgers_come_back_as_they_were_saved() {
  with_store(|store| async move {
    for ledger in 65_633_432..=65_633_434 {
      let checked = CheckedLedger::new(ledger, &fixture(ledger)).unwrap();
      let mut rows = rows_of(&checked).unwrap();
      store.save(&rows, Progress::Follow(ledger)).await.unwrap();
      let before = count(store.pool()).await;
      store.save(&rows, Progress::Follow(ledger)).await.unwrap();
      assert_eq!(count(store.pool()).await, before);

      rows.sort_by_key(|row| row.tx_hash);
      let client = store.pool().get().await.unwrap();
      let closed_at = checked.found.closed_at().unwrap();
      let stored = stored_rows(&client, ledger, closed_at).await.unwrap();
      assert_eq!(stored, rows);
      let stats = ledger_stats(store.pool(), ledger).await.unwrap();
      assert!(stats.indexed && stats.invocations == i64::try_from(rows.len()).unwrap());
      let fresh = freshness(store.pool()).await.unwrap().unwrap();
      assert_eq!((fresh.last_ledger, fresh.closed_at), (ledger, closed_at));
    }
  })
  .await;
}

#[tokio::test]
async fn hostile_arguments_come_back_unchanged() {
  with_store(|store| async move {
    let deep = (0..400).fold(json!(1), |inner, _| json!([inner]));
    let rows = [
      row(1, 1, "a", json!([ADDRESS, {"to": ADDRESS, "n": u64::MAX}])),
      row(1, 2, "a", json!([{"$a": ADDRESS}, {"$a": "1"}])),
      row(1, 3, "a", json!([{"$serde_json::private::Number": "x"}])),
      row(1, 4, "a", deep),
      row(1, 5, "a", json!([i64::MIN, "\u{fffd}", "\u{202e}", ""])),
    ];
    store.save(&rows, Progress::Follow(1)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    let stored = stored_rows(&client, 1, rows[0].closed_at).await.unwrap();
    assert_eq!(stored, rows);
  })
  .await;
}

#[tokio::test]
async fn a_map_that_looks_like_an_address_id_never_shows_an_address() {
  with_store(|store| async move {
    let rows = [
      row(1, 1, "a", json!([ADDRESS])),
      row(1, 2, "a", json!([{"$a": 1}])),
    ];
    store.save(&rows, Progress::Follow(1)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    let stored = stored_rows(&client, 1, rows[0].closed_at).await.unwrap();
    assert_eq!(stored[0].args, json!([ADDRESS]));
    assert_eq!(stored[1].args, json!([{"$a": "1"}]));
  })
  .await;
}

fn piece(start: u32, end: u32, upto: u32) -> Progress {
  Progress::Backfill {
    range: Range { start, end },
    upto,
  }
}

#[tokio::test]
async fn backfill_moves_follow_only_across_ranges_without_a_gap() {
  with_store(|store| async move {
    let worker = || async { store.checkpoint(WORKER).await.unwrap() };
    store.save(&[], piece(10, 20, 20)).await.unwrap();
    assert_eq!(worker().await, None, "backfill must not start follow");

    store.save(&[], Progress::Follow(100)).await.unwrap();
    store.save(&[], piece(5000, 6000, 6000)).await.unwrap();
    assert_eq!(worker().await, Some(100), "101 to 4999 are missing");
    assert!(!ledger_stats(store.pool(), 3000).await.unwrap().indexed);

    store.save(&[], piece(102, 200, 200)).await.unwrap();
    assert_eq!(worker().await, Some(100), "101 is missing");

    // three parts of one catch-up, finishing out of order
    store.save(&[], piece(3001, 4999, 4999)).await.unwrap();
    store.save(&[], piece(101, 1500, 900)).await.unwrap();
    assert_eq!(worker().await, Some(900));
    store.save(&[], piece(1501, 3000, 3000)).await.unwrap();
    assert_eq!(worker().await, Some(900), "901 to 1500 are missing");
    store.save(&[], piece(101, 1500, 1500)).await.unwrap();
    assert_eq!(worker().await, Some(6000));

    store.save(&[], piece(50, 80, 80)).await.unwrap();
    store.save(&[], Progress::Follow(70)).await.unwrap();
    assert_eq!(worker().await, Some(6000), "never backwards");
  })
  .await;
}

#[tokio::test]
async fn a_failed_save_leaves_nothing_behind() {
  with_store(|store| async move {
    let mut rows = vec![row(7, 1, "a", json!([]))];
    rows.push(Row {
      args: json!(["\0"]), // the database refuses this
      ..row(7, 2, "b", json!([]))
    });
    assert!(store.save(&rows, Progress::Follow(7)).await.is_err());
    assert_eq!(count(store.pool()).await, 0);
    assert_eq!(store.checkpoint(WORKER).await.unwrap(), None);
  })
  .await;
}

// serves the fixtures; `fail_once` breaks the first read of that ledger and
// `cut` gives it a predecessor that does not exist
struct Fixtures {
  fail_once: AtomicU32,
  cut: u32,
}

impl Fetch for Fixtures {
  async fn fetch(&self, sequence: u32) -> Result<CheckedLedger> {
    if self.fail_once.load(Ordering::Relaxed) == sequence {
      self.fail_once.store(0, Ordering::Relaxed);
      return Err(ledger_error(sequence, "connection lost"));
    }
    let mut ledger = CheckedLedger::new(sequence, &fixture(sequence))?;
    if sequence == self.cut {
      ledger.previous_hash = [0; 32];
    }
    Ok(ledger)
  }
}

const FIXTURES: Range = Range {
  start: 65_633_432,
  end: 65_633_434,
};

#[tokio::test]
async fn a_backfill_resumes_after_an_error_and_covers_every_ledger() {
  with_store(|store| async move {
    let archive = Fixtures {
      fail_once: AtomicU32::new(65_633_433),
      cut: 0,
    };
    backfill(&store, &archive, FIXTURES, 1).await.unwrap();
    for ledger in FIXTURES.start..=FIXTURES.end {
      let stats = ledger_stats(store.pool(), ledger).await.unwrap();
      assert!(stats.invocations > 0, "{ledger}");
    }
    let done = store.checkpoint(&FIXTURES.checkpoint()).await.unwrap();
    assert_eq!(done, Some(FIXTURES.end));
  })
  .await;
}

#[tokio::test]
async fn nothing_is_stored_from_a_ledger_that_does_not_follow_the_last_one() {
  with_store(|store| async move {
    let broken = || Fixtures {
      fail_once: AtomicU32::new(0),
      cut: 65_633_434,
    };
    let patience = Duration::from_secs(2);
    let archive = broken();
    let work = backfill(&store, &archive, FIXTURES, 1);
    assert!(tokio::time::timeout(patience, work).await.is_err());
    let done = store.checkpoint(&FIXTURES.checkpoint()).await.unwrap();
    assert_eq!(done, Some(65_633_433));

    let mut source = Source::new(broken(), Vec::<Fixtures>::new(), Timestamp::now);
    let work = follow(&store, &mut source, Some(FIXTURES.start));
    assert!(tokio::time::timeout(patience, work).await.is_err());
    assert_eq!(store.checkpoint(WORKER).await.unwrap(), Some(65_633_433));
    let stats = ledger_stats(store.pool(), 65_633_434).await.unwrap();
    assert_eq!(stats.invocations, 0);
  })
  .await;
}

// one call whose argument imitates an address id
struct Imitation;

impl Fetch for Imitation {
  async fn fetch(&self, _: u32) -> Result<CheckedLedger> {
    let mut ledger = CheckedLedger::new(FIXTURES.start, &fixture(FIXTURES.start))?;
    let entry = ScMapEntry {
      key: ScVal::Symbol(ScSymbol("$a".try_into().unwrap())),
      val: ScVal::U32(1),
    };
    ledger.found.calls[0].args = ScVal::Map(Some(ScMap(vec![entry].try_into().unwrap())));
    Ok(ledger)
  }
}

#[tokio::test]
async fn check_accepts_what_was_saved_and_reports_what_was_changed() {
  with_store(|store| async move {
    let ledger = Imitation.fetch(FIXTURES.start).await.unwrap();
    let progress = Progress::Follow(FIXTURES.start);
    let rows = rows_of(&ledger).unwrap();
    store.save(&rows, progress).await.unwrap();
    let run = || check(&store, &Imitation, FIXTURES.start, 1, 1);
    run().await.unwrap();
    let client = store.pool().get().await.unwrap();
    let damage =
      "UPDATE contract_transactions SET fee_charged = fee_charged + 1 WHERE tx_hash = $1";
    let hash = rows[0].tx_hash.as_slice();
    assert_eq!(client.execute(damage, &[&hash]).await.unwrap(), 1);
    assert!(run().await.is_err());
  })
  .await;
}

#[tokio::test]
async fn calls_beyond_a_gap_do_not_make_the_index_fresh() {
  with_store(|store| async move {
    assert_eq!(freshness(store.pool()).await.unwrap(), None);
    let reached = |ledger| {
      let store = store.clone();
      async move {
        let fresh = freshness(store.pool()).await.unwrap().unwrap();
        assert_eq!(
          fresh.closed_at,
          row(fresh.last_ledger, 1, "a", json!([])).closed_at
        );
        assert_eq!(fresh.last_ledger, ledger);
      }
    };
    let first: Vec<_> = (98..=100)
      .map(|ledger| row(ledger, 1, "a", json!([])))
      .collect();
    store.save(&first, Progress::Follow(100)).await.unwrap();
    reached(100).await;
    let late: Vec<_> = (30_000..30_050)
      .map(|ledger| row(ledger, 1, "a", json!([])))
      .collect();
    store
      .save(&late, piece(30_000, 30_049, 30_049))
      .await
      .unwrap();
    reached(100).await;
    store
      .save(&[row(101, 1, "a", json!([]))], piece(101, 29_999, 101))
      .await
      .unwrap();
    reached(101).await;
    store.save(&[], piece(101, 29_999, 29_999)).await.unwrap();
    reached(30_049).await;
  })
  .await;
}

async fn ask(store: &Store, path: &str) -> (u16, Value) {
  let icons = Icons::new("https://horizon.stellar.org").unwrap();
  let request = Request::get(path).body(Body::empty()).unwrap();
  let routes = routes(store.pool().clone(), icons);
  let response = routes.oneshot(request).await.unwrap();
  let status = response.status().as_u16();
  let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
  (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn the_api_answers_from_the_index() {
  with_store(|store| async move {
    assert_eq!(ask(&store, "/status").await.0, 503);
    assert_eq!(ask(&store, "/contracts/busiest").await.0, 503);

    let other = Row {
      contract: [2; 32],
      ..row(500, 3, "work", json!([]))
    };
    let rows = [
      row(499, 1, "work", json!([ADDRESS])),
      row(500, 1, "work", json!([])),
      row(500, 2, "plant", json!([])),
      other,
    ];
    store.save(&rows, Progress::Follow(500)).await.unwrap();

    let (_, stats) = ask(&store, "/ledgers/500/soroban").await;
    assert_eq!(
      stats,
      json!({"invocations": 3, "contracts": 2, "functions": 2, "indexed": true})
    );
    let (_, quiet) = ask(&store, "/ledgers/400/soroban").await;
    assert_eq!(
      (&quiet["invocations"], &quiet["indexed"]),
      (&json!(0), &json!(true))
    );
    let (_, ahead) = ask(&store, "/ledgers/501/soroban").await;
    assert_eq!(ahead["indexed"], json!(false));

    let (status, body) = ask(&store, "/status").await;
    assert_eq!((status, &body["last_ledger"]), (200, &json!(500)));

    let id = Contract(CONTRACT);
    let path = format!("/contracts/{id}/transactions?function=work&limit=1");
    let (_, first) = ask(&store, &path).await;
    let cursor = first["next_cursor"].as_str().unwrap();
    let (_, second) = ask(&store, &format!("{path}&cursor={cursor}")).await;
    assert_eq!(second["next_cursor"], Value::Null);
    let call = &second["transactions"][0];
    assert_eq!(
      (&call["ledger"], &call["args"]),
      (&json!(499), &json!([ADDRESS]))
    );
    assert_eq!(call["fee_charged"], json!("100"), "amounts are text");

    let later = row(700, 1, "work", json!([])); // ends the ten minutes of the calls above
    store.save(&[later], Progress::Follow(700)).await.unwrap();
    let (_, busiest) = ask(&store, "/contracts/busiest").await;
    assert_eq!(busiest["calls"], json!(4));
    assert_eq!(
      busiest["contracts"][0],
      json!({"contract": format!("{id}"), "calls": 3, "function": "work"})
    );
  })
  .await;
}

const DAY: SignedDuration = SignedDuration::from_hours(24);

// adds up every call one by one. Contracts with the same number of calls may
// come in any order, so this holds a ranking against the rows instead of
// building one
fn check_ranking(ranking: &Ranking, rows: &[Row]) {
  assert_eq!(ranking.to.duration_since(ranking.from), DAY);
  let mut wanted: BTreeMap<String, BTreeMap<&str, i64>> = BTreeMap::new();
  for row in rows {
    if row.closed_at >= ranking.from && row.closed_at < ranking.to {
      let functions = wanted.entry(format!("{}", Contract(row.contract)));
      *functions
        .or_default()
        .entry(row.function.as_str())
        .or_default() += 1;
    }
  }
  let total = |functions: &BTreeMap<&str, i64>| functions.values().sum::<i64>();
  assert_eq!(ranking.calls, wanted.values().map(total).sum::<i64>());
  assert_eq!(ranking.contracts.len(), wanted.len().min(20));
  let mut listed = BTreeSet::new();
  for busy in &ranking.contracts {
    let functions = &wanted[&busy.contract];
    assert_eq!(busy.calls, total(functions), "{}", busy.contract);
    let most = functions.values().max().unwrap();
    assert_eq!(&functions[busy.function.as_str()], most);
    assert!(listed.insert(&busy.contract), "{} is twice", busy.contract);
  }
  assert!(ranking.contracts.is_sorted_by(|a, b| a.calls >= b.calls));
  let least = ranking.contracts.last().map_or(0, |busy| busy.calls);
  let left_out = wanted.iter().filter(|(name, _)| !listed.contains(name));
  for (contract, functions) in left_out {
    assert!(total(functions) <= least, "{contract} is missing");
  }
}

#[test]
fn the_busiest_contracts_are_those_with_the_most_calls() {
  let runtime = tokio::runtime::Runtime::new().unwrap();
  // about three days of ledgers, half of them crowded into one hour
  let ledger = prop_oneof![1..50_000_u32, 30_000..30_720_u32];
  let calls = prop::collection::btree_map((ledger, 0..200_u8), (0..30_u8, 0..4_u8), 1..400);
  let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig::with_cases(16));
  runner
    .run(&(calls, 1..60_usize), |(calls, batch)| {
      runtime.block_on(with_store(|store| async move {
        let rows: Vec<Row> = calls
          .iter()
          .map(|((ledger, hash), (contract, function))| Row {
            contract: [*contract; 32],
            ..row(*ledger, *hash, &format!("f{function}"), json!([]))
          })
          .collect();
        let mut kept = Busiest::default();
        let mut stored = Vec::new();
        for batch in rows
          .chunk_by(|a, b| a.ledger == b.ledger)
          .collect::<Vec<_>>()
          .chunks(batch)
        {
          let batch = batch.concat();
          let newest = batch.last().unwrap();
          let progress = Progress::Follow(newest.ledger);
          store.save(&batch, progress).await.unwrap();
          stored.extend(batch.iter().cloned());
          let ranking = kept.ranking(store.pool()).await.unwrap().unwrap();
          assert!(ranking.to <= newest.closed_at);
          assert!(newest.closed_at.duration_since(ranking.to) < SignedDuration::from_mins(10));
          check_ranking(&ranking, &stored);
          let anew = Busiest::default().ranking(store.pool()).await.unwrap();
          assert_eq!(anew, Some(ranking), "a restart changes the answer");
        }
      }));
      Ok(())
    })
    .unwrap();
}

#[tokio::test]
async fn calls_beyond_a_gap_do_not_count_yet() {
  with_store(|store| async move {
    let mut busiest = Busiest::default();
    assert_eq!(busiest.ranking(store.pool()).await.unwrap(), None);
    let rows: Vec<_> = (0..500)
      .map(|ledger| row(ledger, 1, "a", json!([])))
      .collect();
    store
      .save(&rows[..250], Progress::Follow(249))
      .await
      .unwrap();
    store
      .save(&rows[260..], piece(260, 499, 499))
      .await
      .unwrap();
    let ranking = busiest.ranking(store.pool()).await.unwrap().unwrap();
    assert!(ranking.to <= rows[249].closed_at);
    check_ranking(&ranking, &rows[..250]);

    store
      .save(&rows[250..260], piece(250, 259, 259))
      .await
      .unwrap();
    let ranking = busiest.ranking(store.pool()).await.unwrap().unwrap();
    assert!(ranking.to > rows[260].closed_at);
    check_ranking(&ranking, &rows);
  })
  .await;
}

#[tokio::test]
async fn a_count_that_failed_is_not_repeated_at_once() {
  with_store(|store| async move {
    let rows: Vec<_> = (0..500)
      .map(|ledger| row(ledger, 1, "a", json!([])))
      .collect();
    store.save(&rows, Progress::Follow(499)).await.unwrap();
    let client = store.pool().get().await.unwrap();
    let rename = "ALTER TABLE functions RENAME TO away";
    client.batch_execute(rename).await.unwrap();
    let mut busiest = Busiest::default();
    busiest.ranking(store.pool()).await.unwrap_err();

    let rename = "ALTER TABLE away RENAME TO functions";
    client.batch_execute(rename).await.unwrap();
    let error = busiest.ranking(store.pool()).await.unwrap_err();
    assert!(error.to_string().contains("a moment ago"), "{error}");
    tokio::time::sleep(Duration::from_secs(5)).await;
    let ranking = busiest.ranking(store.pool()).await.unwrap().unwrap();
    check_ranking(&ranking, &rows);
  })
  .await;
}

// holds the address table, which every page of calls has to read
async fn blocked(store: &Store) -> Object {
  let client = store.pool().get().await.unwrap();
  let sql = "BEGIN; LOCK TABLE arg_addresses IN ACCESS EXCLUSIVE MODE";
  client.batch_execute(sql).await.unwrap();
  client
}

// queries that still wait for the lock a moment after their clients left
async fn left_behind(lock: &Object) -> String {
  // the database also runs workers of its own, which may wait for the lock too
  let sql = "SELECT coalesce(string_agg(query, '; '), '') FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND backend_type = 'client backend'";
  tokio::time::sleep(Duration::from_millis(500)).await;
  lock.query_one(sql, &[]).await.unwrap().get(0)
}

#[tokio::test]
async fn requests_whose_client_left_free_their_connections() {
  with_store(|store| async move {
    let rows = [row(1, 1, "a", json!([ADDRESS]))];
    store.save(&rows, Progress::Follow(1)).await.unwrap();
    let lock = blocked(&store).await;
    let filter = Filter::default();
    let pages = (0..16).map(|_| transactions(store.pool(), CONTRACT, None, 5, &filter));
    let all = futures_util::future::join_all(pages);
    assert!(
      tokio::time::timeout(Duration::from_secs(1), all)
        .await
        .is_err()
    );

    let answer = tokio::time::timeout(Duration::from_secs(3), freshness(store.pool())).await;
    assert_eq!(answer.unwrap().unwrap().unwrap().last_ledger, 1);
    assert_eq!(left_behind(&lock).await, "");
  })
  .await;
}

#[tokio::test]
async fn a_client_may_leave_at_any_moment() {
  with_store(|store| async move {
    let rows = [row(1, 1, "a", json!([ADDRESS]))];
    store.save(&rows, Progress::Follow(1)).await.unwrap();
    let lock = blocked(&store).await;
    let filter = Filter::default();
    for steps in (0..40).cycle().take(120) {
      let mut page = Box::pin(transactions(store.pool(), CONTRACT, None, 5, &filter));
      let mut left = steps;
      let leave = std::future::poll_fn(|context| {
        if left == 0 {
          return Poll::Ready(());
        }
        left -= 1;
        page.as_mut().poll(context).map(|_| ())
      });
      let _ = tokio::time::timeout(Duration::from_millis(20), leave).await;
    }
    assert_eq!(left_behind(&lock).await, "");
  })
  .await;
}

#[tokio::test]
async fn a_slow_address_lookup_does_not_fail_a_filtered_page() {
  with_store(|store| async move {
    let rows = [row(1, 1, "a", json!([ADDRESS]))];
    store.save(&rows, Progress::Follow(1)).await.unwrap();
    let lock = blocked(&store).await;
    let filter = Filter {
      function: Some("a".to_owned()),
      ..Filter::default()
    };
    let fast = Duration::from_millis(400);
    let page = transactions_within(store.pool(), CONTRACT, None, 5, &filter, fast);
    let unlock = async {
      tokio::time::sleep(Duration::from_millis(1200)).await;
      lock.batch_execute("COMMIT").await.unwrap();
    };
    let (page, ()) = tokio::join!(page, unlock);
    assert_eq!(page.unwrap().transactions[0].args, json!([ADDRESS]));
  })
  .await;
}

#[tokio::test]
async fn an_address_with_pool_options_connects() {
  let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
    return;
  };
  let mark = if url.contains('?') { '&' } else { '?' };
  let url = format!("{url}{mark}pool_max_conns=10&pool_min_conns=1");
  drop(connect(&url).unwrap().get().await.unwrap());
}

fn key(call: &StoredCall) -> (u32, [u8; 32]) {
  (call.ledger, call.tx_hash)
}

const FAST: Duration = Duration::from_secs(20);

// follows the cursors the way the API hands them out
async fn walk(
  store: &Store,
  filter: &Filter,
  limit: usize,
  fast: Duration,
  grow: bool,
) -> Vec<(u32, [u8; 32])> {
  let mut out = Vec::new();
  let mut cursor = None;
  for step in 0..1000_u32 {
    let page = transactions_within(store.pool(), CONTRACT, cursor, limit + 1, filter, fast)
      .await
      .unwrap();
    let more = page.transactions.len() > limit;
    out.extend(page.transactions.iter().take(limit).map(key));
    cursor = match (more, page.continue_below) {
      (true, _) => {
        let (ledger, tx_hash) = *out.last().unwrap();
        Some(Cursor::After { ledger, tx_hash })
      }
      (false, Some(ledger)) => Some(Cursor::Scan(ledger)),
      (false, None) => return out,
    };
    if grow {
      let newer = row(900_000 + step, 9, "f0", json!([]));
      let progress = Progress::Follow(newer.ledger);
      store.save(&[newer], progress).await.unwrap();
    }
  }
  panic!("paging does not end");
}

#[test]
fn walking_all_pages_gives_every_row_once_in_order() {
  let runtime = tokio::runtime::Runtime::new().unwrap();
  // half of the histories sit on the edges of the scan's 30,000-ledger windows
  let ledger = prop_oneof![
    (1..400_u32, 1..2000_u32).prop_map(|(ledger, stretch)| ledger * stretch),
    (0..14_u32, 1..4_u32).prop_map(|(window, offset)| window * 30_000 + offset),
  ];
  let calls = prop::collection::btree_set((ledger, 0..12_u8), 1..120);
  let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig::with_cases(12));
  runner
    .run(&(calls, 1..9_usize), |(calls, limit)| {
      runtime.block_on(with_store(|store| async move {
        let rows: Vec<Row> = calls
          .iter()
          .map(|(ledger, hash)| row(*ledger, *hash, &format!("f{}", hash % 3), json!([])))
          .collect();
        store.save(&rows, Progress::Follow(1)).await.unwrap();
        let middle = rows[rows.len() / 2].closed_at;
        for filter in [
          Filter::default(),
          Filter {
            function: Some("f1".to_owned()),
            ..Filter::default()
          },
          Filter {
            from: Some(middle),
            ..Filter::default()
          },
          Filter {
            function: Some("f2".to_owned()),
            to: Some(middle),
            ..Filter::default()
          },
        ] {
          let mut expected: Vec<_> = rows
            .iter()
            .filter(|row| {
              filter
                .function
                .as_ref()
                .is_none_or(|name| *name == row.function)
                && filter.from.is_none_or(|from| row.closed_at >= from)
                && filter.to.is_none_or(|to| row.closed_at <= to)
            })
            .map(|row| (row.ledger, row.tx_hash))
            .collect();
          expected.sort_unstable_by(|left, right| right.cmp(left));
          assert_eq!(walk(&store, &filter, limit, FAST, false).await, expected);

          // the slow path, which normally starts after two seconds
          assert_eq!(
            walk(&store, &filter, limit, Duration::ZERO, false).await,
            expected
          );
        }
        if rows.iter().all(|row| row.ledger < 900_000) {
          let mut expected: Vec<_> = rows.iter().map(|row| (row.ledger, row.tx_hash)).collect();
          expected.sort_unstable_by(|left, right| right.cmp(left));
          let walked = walk(&store, &Filter::default(), limit, FAST, true).await;
          assert_eq!(walked, expected, "while new ledgers arrive");
        }
      }));
      Ok(())
    })
    .unwrap();
}

#[tokio::test]
async fn an_unknown_contract_or_function_has_no_calls() {
  with_store(|store| async move {
    store
      .save(&[row(1, 1, "a", json!([]))], Progress::Follow(1))
      .await
      .unwrap();
    let missing = Filter {
      function: Some("b".to_owned()),
      ..Filter::default()
    };
    for (contract, filter) in [([9; 32], Filter::default()), (CONTRACT, missing)] {
      let page = transactions(store.pool(), contract, None, 5, &filter).await;
      assert!(page.unwrap().transactions.is_empty());
    }
    assert!(!ledger_stats(store.pool(), 2).await.unwrap().indexed);
  })
  .await;
}
