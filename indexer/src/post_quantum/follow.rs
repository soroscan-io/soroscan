use std::time::Duration;

use deadpool_postgres::Pool;
use futures_util::future::join_all;
use tokio::time::sleep;

use super::find::Found;
use super::store::{last_ledger, save};
use crate::args::hex;
use crate::error::{Error, Result, ledger_error};
use crate::lake::decode;
use crate::remote::Archive;

const TIP_POLL: Duration = Duration::from_secs(5);
const ERROR_BACKOFF: Duration = Duration::from_secs(5);
const LOG_INTERVAL: u32 = 5000;

/// Reads every ledger from `first` on, `at_once` at the same time while it is
/// behind. Continues after the last one stored. It ends at `last`, if any.
pub async fn follow(
  pool: &Pool,
  archive: &Archive,
  first: u32,
  last: Option<u32>,
  at_once: u32,
) -> Result<()> {
  let stored = last_ledger(&pool.get().await?).await?;
  let mut next = stored.map_or(first, |stored| stored.saturating_add(1));
  eprintln!("post-quantum: starting at ledger {next}");
  let mut previous = None;
  let mut width = 1;
  // `next` and `previous` move only past ledgers that are stored
  while last.is_none_or(|last| next <= last) {
    let end = next.saturating_add(width);
    let end = last.map_or(end, |last| end.min(last.saturating_add(1)));
    let (ledgers, failure) = read(archive, next..end, previous).await;
    if let Some(newest) = ledgers.last() {
      let (hash, upto) = (newest.hash, newest.sequence);
      for given in save(pool, first, &ledgers).await? {
        let hash = hex(&given.tx_hash);
        eprintln!("post-quantum: transaction {hash}: a long signature of an unknown kind");
      }
      if upto.checked_div(LOG_INTERVAL) != next.saturating_sub(1).checked_div(LOG_INTERVAL) {
        eprintln!("post-quantum: at ledger {upto}");
      }
      previous = Some(hash);
      next = upto.saturating_add(1);
    }
    width = match failure {
      None => at_once,
      Some(Error::NotAvailable(_)) => {
        sleep(TIP_POLL).await;
        1
      }
      Some(error) => {
        eprintln!("post-quantum: from ledger {next}: {error}");
        sleep(ERROR_BACKOFF).await;
        1
      }
    };
  }
  Ok(())
}

/// The ledgers up to the first that cannot be had, and why it cannot.
async fn read(
  archive: &Archive,
  sequences: std::ops::Range<u32>,
  mut previous: Option<[u8; 32]>,
) -> (Vec<Found>, Option<Error>) {
  let mut ledgers: Vec<Found> = Vec::new();
  for ledger in join_all(sequences.map(|sequence| read_one(archive, sequence))).await {
    let ledger = match ledger {
      Ok(ledger) => ledger,
      Err(error) => return (ledgers, Some(error)),
    };
    if previous.is_some_and(|previous| previous != ledger.previous_hash) {
      let error = ledger_error(ledger.sequence, "does not follow the ledger before it");
      return (ledgers, Some(error));
    }
    previous = Some(ledger.hash);
    ledgers.push(ledger);
  }
  (ledgers, None)
}

async fn read_one(archive: &Archive, sequence: u32) -> Result<Found> {
  let compressed = archive.download(sequence).await?;
  let task = move || Found::read(sequence, &decode(sequence, &compressed)?);
  tokio::task::spawn_blocking(task).await?
}
