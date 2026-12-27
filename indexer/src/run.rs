use std::collections::BTreeSet;
use std::time::Duration;

use futures_util::{StreamExt, TryStreamExt};
use jiff::Timestamp;

use crate::error::{Error, Result};
use crate::remote::{CheckedLedger, Fetch};
use crate::source::Source;
use crate::store::{Progress, Range, Row, Store, WORKER, as_stored, rows_of, stored_rows};

// the network closes a ledger about every 5s and the archive publishes it a
// few seconds later, so a short poll keeps the index near the tip
const TIP_POLL: Duration = Duration::from_secs(2);
const ERROR_BACKOFF: Duration = Duration::from_secs(5);
const LOG_INTERVAL: u32 = 500;

/// Contracts exist on pubnet from this ledger on.
pub const FIRST_CONTRACT_LEDGER: u32 = 50_457_424;
const CHECK_CONCURRENCY: usize = 16;

/// Indexes each new ledger. The database decides where to continue; `start`
/// only counts while it holds no checkpoint. Only one may run at a time.
pub async fn follow<A: Fetch, F: Fetch>(
  store: &Store,
  source: &mut Source<A, F>,
  start: Option<u32>,
) -> Result<()> {
  let mut next = match store.checkpoint(WORKER).await? {
    Some(last) => last.saturating_add(1),
    None => start
      .ok_or_else(|| Error::Usage("no checkpoint yet: pass --start for the first run".into()))?,
  };
  eprintln!("follow: starting at ledger {next}");
  let mut previous = None;
  loop {
    match follow_one(store, source, next, previous).await {
      Ok((hash, calls)) => {
        if next.is_multiple_of(LOG_INTERVAL) {
          eprintln!("follow: at ledger {next} ({calls} calls in this one)");
        }
        previous = Some(hash);
        next = next.saturating_add(1);
      }
      Err(Error::NotAvailable(_)) => tokio::time::sleep(TIP_POLL).await,
      Err(error) => {
        eprintln!("follow: at ledger {next}: {error}");
        tokio::time::sleep(ERROR_BACKOFF).await;
      }
    }
  }
}

async fn follow_one<A: Fetch, F: Fetch>(
  store: &Store,
  source: &mut Source<A, F>,
  sequence: u32,
  previous: Option<[u8; 32]>,
) -> Result<([u8; 32], usize)> {
  let ledger = source.read(sequence).await?;
  ledger.follows(previous)?;
  let rows = rows_of(&ledger)?;
  store.save(&rows, Progress::Follow(sequence)).await?;
  Ok((ledger.hash, rows.len()))
}

/// Indexes a closed range and can be stopped and run again. When the range
/// touches what is already complete, `follow` continues from its end.
pub async fn backfill<A: Fetch>(
  store: &Store,
  archive: &A,
  range: Range,
  concurrency: usize,
) -> Result<()> {
  let name = range.checkpoint();
  let done = store.checkpoint(&name).await?;
  let mut next = done
    .filter(|done| *done >= range.start)
    .map_or(range.start, |done| done.saturating_add(1));
  let mut previous = None;
  eprintln!("backfill: {name}, starting at ledger {next}");
  while next <= range.end {
    let outcome = backfill_from(store, archive, range, concurrency, &mut next, &mut previous);
    if let Err(error) = outcome.await {
      eprintln!("backfill: from ledger {next}: {error}");
      tokio::time::sleep(ERROR_BACKOFF).await;
    }
  }
  eprintln!("backfill: {name} complete");
  match store.checkpoint(WORKER).await? {
    Some(worker) if worker >= range.end => {
      eprintln!(
        "backfill: follow continues at ledger {}",
        worker.saturating_add(1)
      );
    }
    Some(worker) => eprintln!(
      "backfill: ledgers between {worker} and {} are not indexed, so follow continues at {}",
      range.start,
      worker.saturating_add(1)
    ),
    None => eprintln!("backfill: follow has not run yet and needs --start"),
  }
  Ok(())
}

// `next` and `previous` move only after a batch is stored, so an error resumes
// at the first ledger that is not
async fn backfill_from<A: Fetch>(
  store: &Store,
  archive: &A,
  range: Range,
  concurrency: usize,
  next: &mut u32,
  previous: &mut Option<[u8; 32]>,
) -> Result<()> {
  let ledgers = futures_util::stream::iter(*next..=range.end)
    .map(|sequence| archive.fetch(sequence))
    .buffered(concurrency)
    .try_chunks(concurrency)
    .map_err(|error| error.1);
  futures_util::pin_mut!(ledgers);
  while let Some(batch) = ledgers.try_next().await? {
    let mut rows = Vec::new();
    let mut hash = *previous;
    let mut upto = *next;
    for ledger in &batch {
      ledger.follows(hash)?;
      rows.extend(rows_of(ledger)?);
      hash = Some(ledger.hash);
      upto = ledger.sequence;
    }
    store
      .save(&rows, Progress::Backfill { range, upto })
      .await?;
    *previous = hash;
    *next = upto.saturating_add(1);
    if upto % LOG_INTERVAL < u32::try_from(batch.len()).unwrap_or(LOG_INTERVAL) {
      eprintln!("backfill: at ledger {upto} of {}", range.end);
    }
  }
  Ok(())
}

/// Compares stored rows with the archive, every column of every call, on
/// `sample` ledgers spread from `start` to the end of the index, and the counts
/// of the hours these ledgers closed in with the rows stored for them.
pub async fn check<A: Fetch>(
  store: &Store,
  archive: &A,
  start: u32,
  sample: u32,
  seed: u64,
) -> Result<()> {
  let last = store
    .checkpoint(WORKER)
    .await?
    .ok_or_else(|| Error::Usage("nothing is indexed yet".to_owned()))?;
  if start > last {
    return Err(Error::Usage(format!("the index ends at {last}")));
  }
  let ledgers = spread(start, last, sample, seed);
  eprintln!("check: {} ledgers up to {last}", ledgers.len());
  let mut results = futures_util::stream::iter(ledgers)
    .map(|sequence| async move { (sequence, check_one(store, archive, sequence).await) })
    .buffer_unordered(CHECK_CONCURRENCY);
  let (mut ledgers, mut rows, mut different) = (0_u64, 0_u64, 0_u64);
  let mut hours = BTreeSet::new();
  while let Some((sequence, result)) = results.next().await {
    let (hour, outcome) = result?;
    hours.insert(hour);
    ledgers = ledgers.saturating_add(1);
    match outcome {
      Ok(count) => rows = rows.saturating_add(count),
      Err(reason) => {
        different = different.saturating_add(1);
        println!("DIFFERENT ledger {sequence}: {reason}");
      }
    }
  }
  println!("{ledgers} ledgers, {rows} rows equal in every column, {different} ledgers different");
  let miscounted = check_hours(store, hours).await?;
  if different > 0 {
    return Err(Error::Usage(
      "the index differs from the archive".to_owned(),
    ));
  }
  if miscounted > 0 {
    return Err(Error::Usage(
      "the counts differ from the stored calls".to_owned(),
    ));
  }
  Ok(())
}

async fn check_one<A: Fetch>(
  store: &Store,
  archive: &A,
  sequence: u32,
) -> Result<(i64, std::result::Result<u64, String>)> {
  let ledger: CheckedLedger = archive.fetch(sequence).await?;
  let mut wanted = rows_of(&ledger)?;
  wanted.iter_mut().for_each(|row| as_stored(&mut row.args));
  wanted.sort_by_key(|row| row.tx_hash);
  let closed_at = ledger.found.closed_at()?;
  let client = store.pool().get().await?;
  let stored = stored_rows(&client, sequence, closed_at).await?;
  let hour = closed_at.as_second().div_euclid(3600);
  Ok((hour, difference(&wanted, &stored)))
}

// the number of hours, given since 1970, with a wrong, missing or needless count
async fn check_hours(store: &Store, hours: BTreeSet<i64>) -> Result<u64> {
  let mut results = futures_util::stream::iter(hours)
    .map(|hour| check_hour(store, hour))
    .buffer_unordered(CHECK_CONCURRENCY);
  let (mut hours, mut counts, mut different) = (0_u64, 0_i64, 0_u64);
  while let Some(result) = results.next().await {
    let (hour, equal, wrong) = result?;
    hours = hours.saturating_add(1);
    counts = counts.saturating_add(equal);
    if wrong > 0 {
      different = different.saturating_add(1);
      println!("DIFFERENT hour {hour}: {wrong} counts are not the number of stored calls");
    }
  }
  println!("{hours} hours, {counts} counts equal to the stored calls, {different} hours different");
  Ok(different)
}

// one statement sees one state of both tables, also while calls are stored
async fn check_hour(store: &Store, hour: i64) -> Result<(Timestamp, i64, i64)> {
  let sql = "SELECT count(*) FILTER (WHERE same), count(*) FILTER (WHERE NOT same)
    FROM (
      SELECT stored.calls IS NOT DISTINCT FROM counted.calls AS same
      FROM (
        SELECT contract_id, function, count(*) AS calls FROM contract_transactions
        WHERE ledger_closed_at >= $1 AND ledger_closed_at < $2 GROUP BY contract_id, function
      ) AS stored
      FULL JOIN (
        SELECT contract_id, function, calls FROM contract_hours WHERE hour = $1
      ) AS counted USING (contract_id, function)
    ) AS compared";
  let start = |hour: i64| {
    Timestamp::from_second(hour.saturating_mul(3600))
      .map_err(|error| Error::Usage(format!("hour {hour}: {error}")))
  };
  let (start, end) = (start(hour)?, start(hour.saturating_add(1))?);
  let client = store.pool().get().await?;
  let row = client.query_one(sql, &[&start, &end]).await?;
  Ok((start, row.try_get(0)?, row.try_get(1)?))
}

fn difference(wanted: &[Row], stored: &[Row]) -> std::result::Result<u64, String> {
  if wanted.len() != stored.len() {
    return Err(format!(
      "archive has {} calls, the database {}",
      wanted.len(),
      stored.len()
    ));
  }
  match wanted
    .iter()
    .zip(stored)
    .find(|(left, right)| left != right)
  {
    Some((wanted, stored)) => Err(format!("archive {wanted:?}, database {stored:?}")),
    None => Ok(u64::try_from(wanted.len()).unwrap_or(u64::MAX)),
  }
}

// one ledger from each of `count` equal parts, so no stretch goes unchecked;
// the generator is splitmix64, repeatable from its seed
fn spread(first: u32, last: u32, count: u32, seed: u64) -> Vec<u32> {
  let span = u64::from(last.saturating_sub(first)).saturating_add(1);
  let count = u64::from(count).min(span);
  let mut state = seed;
  let mut out = Vec::new();
  for part in 0..count {
    let from = span.saturating_mul(part).checked_div(count).unwrap_or(0);
    let to = span
      .saturating_mul(part.saturating_add(1))
      .checked_div(count)
      .unwrap_or(0);
    state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut mixed = (state ^ (state >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    mixed ^= mixed >> 31;
    let offset = mixed.checked_rem(to.saturating_sub(from)).unwrap_or(0);
    let ledger = u64::from(first).saturating_add(from).saturating_add(offset);
    out.push(u32::try_from(ledger).unwrap_or(last));
  }
  out
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_sample_covers_every_part_once() {
    let ledgers = spread(100, 1099, 10, 7);
    for (part, ledger) in ledgers.iter().enumerate() {
      let from = 100 + u32::try_from(part).unwrap() * 100;
      assert!((from..from + 100).contains(ledger), "{ledger}");
    }
    assert_eq!(ledgers, spread(100, 1099, 10, 7));
    assert_ne!(ledgers, spread(100, 1099, 10, 8));
    assert_eq!(spread(5, 7, 10, 1), [5, 6, 7]);
  }
}
