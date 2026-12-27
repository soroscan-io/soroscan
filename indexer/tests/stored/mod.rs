//! Needs TEST_DATABASE_URL, a server where databases may be created. Each test
//! makes its own and drops it. TimescaleDB keeps a shared memory segment for
//! every database that ever compressed a chunk, so after dozens of runs a server
//! answers "too many dynamic shared memory segments" until it is restarted.

use deadpool_postgres::Pool;
use jiff::{SignedDuration, Timestamp};
use serde_json::Value;
use soroscan_indexer::store::{Progress, Range, Row, Store, connect};
use std::sync::atomic::{AtomicU32, Ordering};

pub const CONTRACT: [u8; 32] = [1; 32];

pub async fn with_database<F: Future<Output = ()>>(test: impl FnOnce(Pool) -> F) {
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
  for sql in [
    format!("CREATE DATABASE {name}"),
    // hours start half an hour apart there, which must not matter
    format!("ALTER DATABASE {name} SET timezone TO 'Asia/Kolkata'"),
  ] {
    admin.batch_execute(&sql).await.unwrap();
  }
  let (server, options) = url.split_once('?').unwrap_or((&url, ""));
  let server = server.rsplit_once('/').unwrap().0;
  test(connect(&format!("{server}/{name}?{options}")).unwrap()).await;
  admin
    .batch_execute(&format!("DROP DATABASE {name} WITH (FORCE)"))
    .await
    .unwrap();
}

pub async fn with_store<F: Future<Output = ()>>(test: impl FnOnce(Store) -> F) {
  with_database(|pool| async {
    let store = Store::new(pool);
    let (first, second) = tokio::join!(store.migrate(), store.migrate());
    first.and(second).unwrap();
    store.migrate().await.unwrap();
    test(store).await;
  })
  .await;
}

pub fn base() -> Timestamp {
  Timestamp::from_second(1_797_000_000).unwrap()
}

pub fn row(ledger: u32, hash: u8, function: &str, args: Value) -> Row {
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

pub async fn compress(pool: &Pool) {
  let sql = "SELECT compress_chunk(chunk, if_not_compressed => true)
    FROM show_chunks('contract_transactions') AS chunk";
  let client = pool.get().await.unwrap();
  client.batch_execute(sql).await.unwrap();
}

pub fn piece(start: u32, end: u32, upto: u32) -> Progress {
  Progress::Backfill {
    range: Range { start, end },
    upto,
  }
}
