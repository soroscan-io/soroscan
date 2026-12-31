use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::Duration;

use deadpool_postgres::{ClientWrapper, Object, Pool, Transaction};
use futures_util::{TryStreamExt, pin_mut};
use jiff::{SignedDuration, Timestamp};
use tokio::sync::oneshot;
use tokio::time::sleep;
use tokio_postgres::error::SqlState;

use crate::error::{Error, Result};
use crate::extract::moment;
use crate::history::stored_calls::{StoredCall, StoredCalls, StoredNames};
use crate::history::times::Times;
use crate::query::{freshness, ledger_of};
use crate::run::{FIRST_CONTRACT_LEDGER, compare_counts};
use crate::store::{FORGOTTEN, advance, bytes32, checkpoint};

// so much stays, however far the index of every transaction is
const KEPT: SignedDuration = SignedDuration::from_hours(14 * 24);

const FORGET_LOCK: i64 = 7_640_892; // any number no other program locks

// one core and little memory, because other programs need the machine too
const SETTINGS: &str = "SET client_connection_check_interval = '1s';
  SET idle_in_transaction_session_timeout = 0;
  SET lock_timeout = '10s';
  SET max_parallel_workers_per_gather = 0;
  SET statement_timeout = 0;
  SET work_mem = '64MB'";

// While this program waits for a week that somebody reads, everybody who comes
// later waits too. So it gives up soon, lets them go first and tries it again.
const DELETION_LIMIT: &str = "SET LOCAL lock_timeout = '2s'";
// Seconds before each attempt, in all more than a request of the API may take
const PAUSES: [u64; 5] = [0, 5, 5, 5, 5];

const WEEKS: &str = "SELECT format('%I.%I', chunk_schema, chunk_name), range_start, range_end,
    (SELECT coalesce(sum(calls), 0)::bigint FROM contract_hours WHERE hour >= range_start AND hour < range_end),
    total_bytes
  FROM timescaledb_information.chunks
  JOIN chunks_detailed_size('contract_transactions') USING (chunk_schema, chunk_name)
  WHERE hypertable_schema = current_schema() AND hypertable_name = 'contract_transactions'
  ORDER BY range_start";

const OLDEST: &str = "SELECT min(range_start) FROM timescaledb_information.chunks
  WHERE hypertable_schema = current_schema() AND hypertable_name = 'contract_transactions'";

/// The stored calls of a week. The database keeps them in a table of their own.
#[derive(Debug)]
struct Week {
  table: String,
  start: Timestamp,
  end: Timestamp,
  /// They begin where those of the week before end. A week without a stored call
  /// has no table, so its ledgers are compared with the next one.
  ledgers: Range<u32>,
  calls: i64,
  bytes: i64,
}

impl Week {
  fn describe(&self) -> String {
    let day = |time: Timestamp| time.strftime("%Y-%m-%d %H:%M");
    format!(
      "{} to {}, ledgers {} to {}, {} calls, {}",
      day(self.start),
      day(self.end),
      self.ledgers.start,
      self.ledgers.end.saturating_sub(1),
      self.calls,
      megabytes(self.bytes)
    )
  }
}

fn megabytes(bytes: i64) -> String {
  format!("{} MB", bytes.div_euclid(1_000_000))
}

/// Names the weeks of stored calls that the index in this folder lists too. With
/// `delete` they go, the oldest first, each only after its counts were compared
/// with its calls, and its calls with the index. The first thing that is different
/// ends it, and that week stays.
pub async fn forget(pool: &Pool, folder: &Path, delete: bool) -> Result<()> {
  let times = Times::open(folder)?;
  let fresh = freshness(pool).await?;
  let fresh = fresh.ok_or_else(|| Error::Usage("nothing is indexed yet".to_owned()))?;
  let newest = fresh.closed_at.min(Timestamp::now());
  let kept_from = newest.saturating_sub(KEPT).unwrap_or(Timestamp::MIN);
  let limit = kept_from.min(moment(times.end()?)?);

  // the settings must not reach another user of the pool
  let mut client = Object::take(pool.get().await?);
  client.batch_execute(SETTINGS).await?;
  if delete {
    lock(&client).await?;
  }
  let forgotten = checkpoint(&pool.get().await?, FORGOTTEN).await?;
  if let Some(upto) = forgotten {
    println!("calls up to ledger {upto} were deleted before");
  }
  let first = forgotten.map_or(FIRST_CONTRACT_LEDGER, |upto| upto.saturating_add(1));
  if times.first_ledger() > first {
    let reason = format!(
      "the index begins at ledger {}, but calls are compared from ledger {first} on",
      times.first_ledger()
    );
    return Err(Error::Usage(reason));
  }
  let mut weeks = weeks(&client, &times, first).await?;
  let old = weeks.partition_point(|week| week.end <= limit);
  let kept = weeks.split_off(old);
  for week in &weeks {
    println!("{}", week.describe());
  }
  let calls = weeks.iter().map(|week| week.calls);
  let bytes = weeks.iter().map(|week| week.bytes);
  println!(
    "{} weeks can go, with {} calls and {}; {} later ones stay",
    weeks.len(),
    calls.fold(0, i64::saturating_add),
    megabytes(bytes.fold(0, i64::saturating_add)),
    kept.len()
  );
  if !delete {
    println!("nothing was deleted, that takes --delete");
    return Ok(());
  }
  for week in &weeks {
    forget_week(&mut client, folder, &times, week).await?;
  }
  Ok(())
}

async fn weeks(client: &ClientWrapper, times: &Times, mut first: u32) -> Result<Vec<Week>> {
  let rows = client.query(WEEKS, &[]).await?;
  rows
    .iter()
    .map(|row| {
      let end: Timestamp = row.try_get(2)?;
      let ledgers = first..times.first_since(u64::try_from(end.as_second()).unwrap_or(0))?;
      first = ledgers.end;
      Ok(Week {
        table: row.try_get(0)?,
        start: row.try_get(1)?,
        end,
        ledgers,
        calls: row.try_get(3)?,
        bytes: row.try_get(4)?,
      })
    })
    .collect()
}

// the lock goes with the connection
async fn lock(client: &ClientWrapper) -> Result<()> {
  let sql = "SELECT pg_try_advisory_lock($1)";
  let is_free: bool = client.query_one(sql, &[&FORGET_LOCK]).await?.try_get(0)?;
  if !is_free {
    let reason = "another program deletes stored calls at this moment";
    return Err(Error::Usage(reason.to_owned()));
  }
  Ok(())
}

async fn forget_week(
  client: &mut ClientWrapper,
  folder: &Path,
  times: &Times,
  week: &Week,
) -> Result<()> {
  let mut transaction = client.transaction().await?;
  // no call comes into this week while it is compared, but others go on
  let lock = format!("LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE", week.table);
  transaction.batch_execute(&lock).await?;
  let agreement = compare_counts(&transaction, week.start, week.end).await?;
  if let Some(hour) = agreement.first_different {
    let reason = format!(
      "the stored calls add up to something else than {} of the counts, the first of them in the hour from {hour}",
      agreement.different
    );
    return Err(Error::Usage(reason));
  }
  let calls = stored_calls(&transaction, times, week).await?;
  let names = stored_names(&transaction, week).await?;
  let count = calls.count();
  let by_network = compare_apart(calls, names, folder.to_owned()).await?;
  delete_when_free(&mut transaction, week).await?;
  transaction.commit().await?;
  println!(
    "deleted: {}; compared were {} counts and {count} calls, of which the network had started {by_network} itself",
    week.describe(),
    agreement.equal
  );
  Ok(())
}

async fn stored_calls(
  transaction: &Transaction<'_>,
  times: &Times,
  week: &Week,
) -> Result<StoredCalls> {
  let mut calls = StoredCalls::of(week.ledgers.clone(), times)?;
  let sql = "SELECT ledger, ledger_closed_at, contract_id, function, tx_hash
    FROM contract_transactions WHERE ledger_closed_at >= $1 AND ledger_closed_at < $2";
  let rows = transaction.query_raw(sql, [&week.start, &week.end]).await?;
  pin_mut!(rows);
  while let Some(row) = rows.try_next().await? {
    calls.add(&StoredCall {
      ledger: ledger_of(&row)?,
      closed_at: row.try_get(1)?,
      contract: row.try_get(2)?,
      function: row.try_get(3)?,
      hash: bytes32(row.try_get(4)?)?,
    })?;
  }
  Ok(calls)
}

async fn stored_names(transaction: &Transaction<'_>, week: &Week) -> Result<StoredNames> {
  let mut names = StoredNames::default();
  let sql = "SELECT contract_id, id FROM contracts
    WHERE id IN (SELECT contract_id FROM contract_hours WHERE hour >= $1 AND hour < $2)";
  for row in transaction.query(sql, &[&week.start, &week.end]).await? {
    let contract = bytes32(row.try_get(0)?)?;
    names.contracts.insert(contract, row.try_get(1)?);
  }
  let sql = "SELECT name, id FROM functions
    WHERE id IN (SELECT function FROM contract_hours WHERE hour >= $1 AND hour < $2)";
  for row in transaction.query(sql, &[&week.start, &week.end]).await? {
    let function: String = row.try_get(0)?;
    names
      .functions
      .insert(function.into_bytes(), row.try_get(1)?);
  }
  Ok(names)
}

// in a thread that nobody waits for when the program has to stop
async fn compare_apart(calls: StoredCalls, names: StoredNames, folder: PathBuf) -> Result<usize> {
  let (sender, receiver) = oneshot::channel();
  std::thread::spawn(move || sender.send(calls.compare(&folder, &names)));
  let nothing = |_| Error::Unexpected("the comparison ended without an answer".to_owned());
  receiver.await.map_err(nothing)?
}

async fn delete_when_free(transaction: &mut Transaction<'_>, week: &Week) -> Result<()> {
  for pause in PAUSES {
    sleep(Duration::from_secs(pause)).await;
    let attempt = transaction.savepoint("attempt").await?;
    match delete(&attempt, week).await {
      Err(Error::Database(error)) if error.code() == Some(&SqlState::LOCK_NOT_AVAILABLE) => {
        attempt.rollback().await?;
      }
      Err(error) => return Err(error),
      Ok(()) => return Ok(attempt.commit().await?),
    }
  }
  let day = week.start.strftime("%Y-%m-%d");
  let reason = format!("others were reading the week from {day} the whole time, so it stays");
  Err(Error::Usage(reason))
}

async fn delete(transaction: &Transaction<'_>, week: &Week) -> Result<()> {
  // Whoever stores calls takes these two in the same order, and reads the
  // checkpoint of the deletion last. So it finishes first or sees this one.
  let locks = format!(
    "{DELETION_LIMIT};
     LOCK TABLE {} IN ACCESS EXCLUSIVE MODE;
     LOCK TABLE checkpoints IN SHARE ROW EXCLUSIVE MODE",
    week.table
  );
  transaction.batch_execute(&locks).await?;
  let oldest: Option<Timestamp> = transaction.query_one(OLDEST, &[]).await?.try_get(0)?;
  if oldest != Some(week.start) {
    let reason = "older calls than those of the week to delete were stored in the meantime";
    return Err(Error::Usage(reason.to_owned()));
  }
  let last = week.ledgers.end.saturating_sub(1);
  advance(transaction, FORGOTTEN, last).await?;
  let sql = "SELECT drop_chunks('contract_transactions', newer_than => $1::timestamptz, older_than => $2::timestamptz)::text";
  let dropped = transaction.query(sql, &[&week.start, &week.end]).await?;
  if dropped.len() != 1 {
    let reason = format!("{} weeks would go in place of one", dropped.len());
    return Err(Error::Unexpected(reason));
  }
  Ok(())
}
