use std::path::PathBuf;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
  #[error("ledger {ledger}: {reason}")]
  Ledger { ledger: u32, reason: String },
  /// The source does not hold the ledger, which is normal near the tip. An
  /// RPC server also answers this for ledgers older than its range.
  #[error("ledger {0} is not available yet")]
  NotAvailable(u32),
  #[error("{0}")]
  Usage(String),
  #[error("xdr: {0}")]
  Xdr(#[from] stellar_xdr::Error),
  #[error("zstd: {0}")]
  Zstd(std::io::Error),
  #[error("http: {}", with_causes(.0))]
  Http(#[source] reqwest::Error),
  #[error("json: {0}")]
  Json(#[from] serde_json::Error),
  #[error("database: {}", with_causes(.0))]
  Database(#[from] tokio_postgres::Error),
  #[error("database pool: {}", with_causes(.0))]
  Pool(#[from] deadpool_postgres::PoolError),
  #[error("task: {0}")]
  Task(#[from] tokio::task::JoinError),
  #[error("{}: {source}", .path.display())]
  File {
    path: PathBuf,
    source: std::io::Error,
  },
  #[error("{} {reason}", .path.display())]
  Damaged { path: PathBuf, reason: String },
  #[error("{}: {free} GB are free on this disk, and {keep_free} GB must stay free{}", .path.display(), after(*needed))]
  NoRoom {
    path: PathBuf,
    free: u64,
    needed: u64,
    keep_free: u64,
  },
  #[error("ledger {ledger}: server answered {status}")]
  Refused {
    ledger: u32,
    status: reqwest::StatusCode,
  },
  #[error("{0}: response is too large")]
  TooLarge(String),
  /// Data that decodes, but says something that cannot be.
  #[error("{0}")]
  Unexpected(String),
  /// Whoever asked has gone by now.
  #[error("took too long")]
  TooLate,
  /// An answer would lack the calls that were deleted.
  #[error("calls up to ledger {0} are not stored any more")]
  Forgotten(u32),
  /// Deleted calls that are stored once more would be counted twice.
  #[error("ledger {ledger} cannot be stored again, calls up to ledger {upto} were deleted")]
  StoredBefore { ledger: u32, upto: u32 },
}

pub type Result<T> = std::result::Result<T, Error>;

// some urls hold a secret, such as the address alarms go to
impl From<reqwest::Error> for Error {
  fn from(source: reqwest::Error) -> Self {
    Self::Http(source.without_url())
  }
}

// these libraries keep the real reason, such as a refused connection, in the
// chain of causes
fn with_causes(error: &dyn std::error::Error) -> String {
  let mut text = error.to_string();
  let mut cause = error.source();
  while let Some(inner) = cause {
    text.push_str(": ");
    text.push_str(&inner.to_string());
    cause = inner.source();
  }
  text
}

fn after(needed: u64) -> String {
  if needed == 0 {
    return String::new();
  }
  format!(" after {needed} GB more are written")
}

pub fn ledger_error(ledger: u32, reason: impl Into<String>) -> Error {
  Error::Ledger {
    ledger,
    reason: reason.into(),
  }
}
