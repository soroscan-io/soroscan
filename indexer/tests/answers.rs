//! Asks for the same calls with and without a history. Without one they all
//! come from the database, which another part of the program has filled.

#![allow(
  clippy::unwrap_used,
  clippy::indexing_slicing,
  clippy::arithmetic_side_effects
)]

#[allow(dead_code)] // other tests need more of it
mod stored;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use serde_json::Value;
use soroscan_indexer::api::history::History;
use soroscan_indexer::api::routes;
use soroscan_indexer::history::chain::Link;
use soroscan_indexer::history::chunk::Chunk;
use soroscan_indexer::history::ledger::LedgerFacts;
use soroscan_indexer::history::manifest::Segment;
use soroscan_indexer::history::reader::{Lake, SingleLedgers};
use soroscan_indexer::history::room::Room;
use soroscan_indexer::history::store::Store as IndexStore;
use soroscan_indexer::icons::Icons;
use soroscan_indexer::lake::{decode, object_key};
use soroscan_indexer::remote::CheckedLedger;
use soroscan_indexer::store::{Progress, Store, rows_of};
use stellar_strkey::Contract;
use stellar_xdr::LedgerCloseMeta;
use stored::with_store;
use tower::ServiceExt;

const LEDGERS: [u32; 3] = [65_633_432, 65_633_433, 65_633_434];

fn fixtures() -> PathBuf {
  Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn fixture(sequence: u32) -> LedgerCloseMeta {
  let compressed = std::fs::read(fixtures().join(object_key(sequence))).unwrap();
  decode(sequence, &compressed).unwrap()
}

fn facts(sequence: u32) -> LedgerFacts {
  LedgerFacts::read(sequence, &fixture(sequence)).unwrap()
}

/// An index of ledgers in a folder of its own. Of every other call it knows
/// only that there is one, as of those that are too many to be kept.
fn index_of(name: &str, sequences: &[u32]) -> PathBuf {
  let name = format!("answers-{}-{name}", std::process::id());
  let folder = std::env::temp_dir().join(name);
  std::fs::create_dir_all(&folder).unwrap();
  let mut chunk = Chunk::new(sequences[0]);
  let mut links = Vec::new();
  for sequence in sequences {
    let mut ledger = facts(*sequence);
    for transaction in ledger.transactions.iter_mut().step_by(2) {
      transaction.arguments = None;
    }
    chunk.add(&ledger).unwrap();
    links.push(Link::from(&ledger));
  }
  let room = Room {
    folder: folder.clone(),
    keep_free: None,
  };
  let segment = Segment::new(links[0], links[links.len() - 1]);
  IndexStore::open(room, false)
    .unwrap()
    .add(chunk, segment)
    .unwrap();
  folder
}

async fn ask(routes: &Router, path: &str) -> Value {
  let request = Request::get(path).body(Body::empty()).unwrap();
  let response = routes.clone().oneshot(request).await.unwrap();
  let status = response.status();
  let body = to_bytes(response.into_body(), 1 << 24).await.unwrap();
  let body: Value = serde_json::from_slice(&body).unwrap();
  assert_eq!(status, StatusCode::OK, "{path}: {body}");
  body
}

/// Every call that the pages give, by ledger and hash.
async fn walk(routes: &Router, path: &str) -> BTreeMap<(u64, String), Value> {
  let mut calls = BTreeMap::new();
  let mut cursor = String::new();
  let mut before = u64::MAX;
  loop {
    let page = ask(routes, &format!("{path}{cursor}")).await;
    for call in page["transactions"].as_array().unwrap() {
      let ledger = call["ledger"].as_u64().unwrap();
      let hash = call["tx_hash"].as_str().unwrap().to_owned();
      assert!(ledger <= before);
      before = ledger;
      let again = calls.insert((ledger, hash), call.clone());
      assert_eq!(again, None, "{path}{cursor}");
    }
    let Some(next) = page["next_cursor"].as_str() else {
      return calls;
    };
    cursor = format!("&cursor={next}");
  }
}

async fn saved(store: &Store) {
  for sequence in LEDGERS {
    let ledger = CheckedLedger::new(sequence, &fixture(sequence)).unwrap();
    let rows = rows_of(&ledger).unwrap();
    store.save(&rows, Progress::Follow(sequence)).await.unwrap();
  }
}

#[tokio::test]
async fn calls_are_the_same_with_and_without_a_history() {
  with_store(|store| async move {
    saved(&store).await;
    let site = |history| {
      let icons = Icons::new("https://horizon.example").unwrap();
      routes(store.pool().clone(), icons, history)
    };
    let folder = index_of("calls", &LEDGERS[..2]);
    let ledgers = SingleLedgers::new(Lake::Folder(fixtures())).unwrap();
    let history = Arc::new(History::new(folder.clone(), ledgers));
    history.current.renew().await.unwrap();
    let (old, new) = (site(None), site(Some(history)));

    let ledgers = LEDGERS.map(facts);
    let transactions = ledgers.iter().flat_map(|ledger| &ledger.transactions);
    let called = transactions.filter_map(|transaction| {
      let (contract, function) = transaction.called()?;
      Some((contract, String::from_utf8(function.to_vec()).unwrap()))
    });
    let called: BTreeMap<[u8; 32], String> = called.collect();
    assert_eq!(called.len(), 19);

    for (contract, function) in called {
      for query in [
        "limit=20",
        &format!("limit=30&function={function}"),
        "limit=50&from=2026-11-23T17:00:11Z",
        "limit=25&to=2026-11-23T17:00:11.9Z",
      ] {
        let path = format!("/contracts/{}/transactions?{query}", Contract(contract));
        assert_eq!(walk(&new, &path).await, walk(&old, &path).await, "{path}");
      }
    }
    for sequence in LEDGERS {
      let path = format!("/ledgers/{sequence}/soroban");
      assert_eq!(ask(&new, &path).await, ask(&old, &path).await);
    }
    std::fs::remove_dir_all(folder).unwrap();
  })
  .await;
}
