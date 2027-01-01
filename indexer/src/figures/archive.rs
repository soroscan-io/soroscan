//! Reads single ledgers of the public archive, and tries again when it fails.

use std::time::Duration;

use stellar_xdr::LedgerCloseMeta;
use tokio::time::sleep;

use crate::error::{Error, Result};
use crate::history::ledger::verify_known;
use crate::history::reader::SingleLedgers;

const ATTEMPTS: u32 = 5;
const FIRST_PAUSE: Duration = Duration::from_secs(1);

/// What `read` finds in a ledger whose hashes are right. A ledger that is not
/// in the archive yet comes a few seconds after the network closed it.
pub async fn read_ledger<T: Send + 'static>(
  ledgers: &SingleLedgers,
  sequence: u32,
  read: impl Fn(&LedgerCloseMeta) -> Result<T> + Send + Clone + 'static,
) -> Result<T> {
  let mut pause = FIRST_PAUSE;
  let mut attempt = 1;
  loop {
    let read = read.clone();
    let checked = move |ledger: &LedgerCloseMeta| {
      verify_known(sequence, ledger)?;
      read(ledger)
    };
    match ledgers.with(sequence, checked).await {
      Err(error @ (Error::Http(_) | Error::Refused { .. } | Error::NotAvailable(_)))
        if attempt < ATTEMPTS =>
      {
        eprintln!("figures: ledger {sequence}: {error}");
        sleep(pause).await;
        pause = pause.saturating_mul(2);
        attempt = attempt.saturating_add(1);
      }
      outcome => return outcome,
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::reader::Lake;
  use crate::remote::Archive;
  use axum::Router;
  use axum::http::StatusCode;
  use std::sync::Arc;
  use std::sync::atomic::{AtomicU32, Ordering};
  use tokio::net::TcpListener;

  #[tokio::test]
  async fn a_busy_archive_is_asked_again() {
    let asked = Arc::new(AtomicU32::new(0));
    let count = Arc::clone(&asked);
    let app = Router::new().fallback(move || {
      let is_first = count.fetch_add(1, Ordering::SeqCst) == 0;
      let ledger = include_bytes!("../../tests/figures/66237402.xdr.zst");
      async move {
        if is_first {
          return (StatusCode::SERVICE_UNAVAILABLE, Vec::new());
        }
        (StatusCode::OK, ledger.to_vec())
      }
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    let archive = Lake::Archive(Archive::new(&url).unwrap());
    let ledgers = SingleLedgers::new(archive).unwrap();
    read_ledger(&ledgers, 66_237_402, |_| Ok(())).await.unwrap();
    assert_eq!(asked.load(Ordering::SeqCst), 2);
  }
}
