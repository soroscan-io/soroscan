use std::collections::BTreeMap;
use std::time::Duration;

use deadpool_postgres::GenericClient;
use futures_util::{StreamExt, TryStreamExt};
use jiff::Timestamp;

use crate::error::{Error, Result};
use crate::remote::{CheckedLedger, Fetch};
use crate::source::Source;
use crate::store::{
  FORGOTTEN, Progress, Range, Row, Store, WORKER, as_stored, checkpoint, rows_of, stored_rows,
};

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
      Err(error @ Error::StoredBefore { .. }) => return Err(error),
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
  // a range that was complete may have been deleted since
  let first = if next > range.end { range.start } else { next };
  if let Some(upto) = store.checkpoint(FORGOTTEN).await?
    && first <= upto
  {
    return Err(Error::StoredBefore {
      ledger: first,
      upto,
    });
  }
  let mut previous = None;
  eprintln!("backfill: {name}, starting at ledger {next}");
  while next <= range.end {
    let outcome = backfill_from(store, archive, range, concurrency, &mut next, &mut previous);
    match outcome.await {
      Ok(()) => {}
      Err(error @ Error::StoredBefore { .. }) => return Err(error),
      Err(error) => {
        eprintln!("backfill: from ledger {next}: {error}");
        tokio::time::sleep(ERROR_BACKOFF).await;
      }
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
/// of the hours these ledgers closed in with the rows stored for them. Ledgers
/// whose calls were deleted are left out.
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
  let start = match store.checkpoint(FORGOTTEN).await? {
    Some(upto) if start <= upto => {
      println!("calls up to ledger {upto} are not stored any more, only later ones are compared");
      upto.saturating_add(1)
    }
    Some(_) | None => start,
  };
  let ledgers = spread(start, last, sample, seed);
  eprintln!("check: {} ledgers up to {last}", ledgers.len());
  let mut results = futures_util::stream::iter(ledgers)
    .map(|sequence| async move { (sequence, check_one(store, archive, sequence).await) })
    .buffer_unordered(CHECK_CONCURRENCY);
  let (mut ledgers, mut rows, mut different) = (0_u64, 0_u64, 0_u64);
  let mut hours = BTreeMap::new();
  while let Some((sequence, result)) = results.next().await {
    let (hour, outcome) = result?;
    hours.insert(hour, sequence);
    ledgers = ledgers.saturating_add(1);
    match outcome {
      Outcome::Equal(count) => rows = rows.saturating_add(count),
      Outcome::Forgotten => println!("the calls of ledger {sequence} are not stored any more"),
      Outcome::Different(reason) => {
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

enum Outcome {
  Equal(u64),
  Different(String),
  /// Its calls were deleted since the check began.
  Forgotten,
}

// asked after a difference was found, because a deletion can come at any moment
async fn is_forgotten(client: &impl GenericClient, sequence: u32) -> Result<bool> {
  let forgotten = checkpoint(client, FORGOTTEN).await?;
  Ok(forgotten.is_some_and(|upto| sequence <= upto))
}

async fn check_one<A: Fetch>(store: &Store, archive: &A, sequence: u32) -> Result<(i64, Outcome)> {
  let ledger: CheckedLedger = archive.fetch(sequence).await?;
  let mut wanted = rows_of(&ledger)?;
  wanted.iter_mut().for_each(|row| as_stored(&mut row.args));
  wanted.sort_by_key(|row| row.tx_hash);
  let closed_at = ledger.found.closed_at()?;
  let client = store.pool().get().await?;
  let stored = stored_rows(&client, sequence, closed_at).await?;
  let outcome = match difference(&wanted, &stored) {
    Ok(count) => Outcome::Equal(count),
    Err(_) if is_forgotten(&client, sequence).await? => Outcome::Forgotten,
    Err(reason) => Outcome::Different(reason),
  };
  Ok((closed_at.as_second().div_euclid(3600), outcome))
}

// The number of hours with a wrong, missing or needless count. They are given
// since 1970, each with a ledger that closed in it.
async fn check_hours(store: &Store, hours: BTreeMap<i64, u32>) -> Result<u64> {
  let mut results = futures_util::stream::iter(hours)
    .map(|(hour, sequence)| check_hour(store, hour, sequence))
    .buffer_unordered(CHECK_CONCURRENCY);
  let (mut hours, mut counts, mut different) = (0_u64, 0_i64, 0_u64);
  while let Some(agreement) = results.next().await {
    let Some(agreement) = agreement? else {
      continue;
    };
    hours = hours.saturating_add(1);
    counts = counts.saturating_add(agreement.equal);
    if let Some(hour) = agreement.first_different {
      different = different.saturating_add(1);
      let wrong = agreement.different;
      println!(
        "DIFFERENT hour {hour}: the stored calls add up to something else than {wrong} of its counts"
      );
    }
  }
  println!("{hours} hours, {counts} counts equal to the stored calls, {different} hours different");
  Ok(different)
}

// None when the calls of the ledger, and so of its hour, were deleted
async fn check_hour(store: &Store, hour: i64, sequence: u32) -> Result<Option<Agreement>> {
  let start = |hour: i64| {
    Timestamp::from_second(hour.saturating_mul(3600))
      .map_err(|error| Error::Usage(format!("hour {hour}: {error}")))
  };
  let client = store.pool().get().await?;
  let agreement = compare_counts(&client, start(hour)?, start(hour.saturating_add(1))?).await?;
  let is_gone = agreement.different > 0 && is_forgotten(&client, sequence).await?;
  Ok((!is_gone).then_some(agreement))
}

/// How many counts are what the stored calls add up to.
#[derive(Debug)]
pub(crate) struct Agreement {
  pub equal: i64,
  /// Wrong, missing or needless ones.
  pub different: i64,
  pub first_different: Option<Timestamp>,
}

/// Compares everything that is counted in the hours between two moments with
/// the calls stored for them.
// one statement sees one state of both tables, also while calls are stored
pub(crate) async fn compare_counts(
  client: &impl GenericClient,
  from: Timestamp,
  until: Timestamp,
) -> Result<Agreement> {
  let sql = "SELECT count(*) FILTER (WHERE same), count(*) FILTER (WHERE NOT same),
      min(hour) FILTER (WHERE NOT same)
    FROM (
      SELECT hour, stored.calls IS NOT DISTINCT FROM counted.calls
        AND stored.fees IS NOT DISTINCT FROM counted.fees
        AND stored.first_called_at IS NOT DISTINCT FROM counted.first_called_at
        AND stored.last_called_at IS NOT DISTINCT FROM counted.last_called_at AS same
      FROM (
        SELECT date_bin('1 hour', ledger_closed_at, 'epoch') AS hour, contract_id, function,
          count(*) AS calls, sum(fee_charged) AS fees,
          min(ledger_closed_at) AS first_called_at, max(ledger_closed_at) AS last_called_at
        FROM contract_transactions
        WHERE ledger_closed_at >= $1 AND ledger_closed_at < $2
        GROUP BY 1, 2, 3
      ) AS stored
      FULL JOIN (
        SELECT * FROM contract_hours WHERE hour >= $1 AND hour < $2
      ) AS counted USING (hour, contract_id, function)
    ) AS compared";
  let row = client.query_one(sql, &[&from, &until]).await?;
  Ok(Agreement {
    equal: row.try_get(0)?,
    different: row.try_get(1)?,
    first_different: row.try_get(2)?,
  })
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
