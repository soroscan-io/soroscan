use jiff::{SignedDuration, Timestamp};

use crate::error::{Error, Result, ledger_error};
use crate::remote::{Archive, CheckedLedger, Fetch, Rpc};

// the archive normally trails the network by seconds, so two minutes without
// a new ledger means it has stopped publishing
const ARCHIVE_PATIENCE: SignedDuration = SignedDuration::from_secs(120);

// a hanging archive uses up the whole client timeout, and a ledger closes
// about every 5s, so asking it for each one would never catch up
const ARCHIVE_RETRY: SignedDuration = SignedDuration::from_secs(300);

// servers run by different operators, so that one faulty operator cannot
// decide what is stored
pub const FALLBACK_URLS: [&str; 2] = [
  "https://rpc.lightsail.network",
  "https://mainnet.sorobanrpc.com",
];

type Clock = fn() -> Timestamp;

/// Reads from the archive, and from RPC servers while the archive has stopped.
/// A ledger from the servers counts only when all of them agree.
pub struct Source<A, F> {
  archive: A,
  fallbacks: Vec<F>,
  clock: Clock,
  archive_seen_at: Timestamp,
  archive_retry_at: Option<Timestamp>,
  on_fallback: bool,
}

impl Source<Archive, Rpc> {
  pub fn pubnet(archive: Archive) -> Result<Self> {
    let fallbacks = FALLBACK_URLS
      .iter()
      .map(|url| Rpc::new(url))
      .collect::<Result<_>>()?;
    Ok(Self::new(archive, fallbacks, Timestamp::now))
  }
}

impl<A: Fetch, F: Fetch> Source<A, F> {
  pub fn new(archive: A, fallbacks: Vec<F>, clock: Clock) -> Self {
    Self {
      archive,
      fallbacks,
      clock,
      archive_seen_at: clock(),
      archive_retry_at: None,
      on_fallback: false,
    }
  }

  pub async fn read(&mut self, sequence: u32) -> Result<CheckedLedger> {
    if self.archive_retry_at.is_some_and(|at| (self.clock)() < at) {
      return self.read_fallbacks(sequence).await;
    }
    let archive_error = match self.archive.fetch(sequence).await {
      Ok(ledger) => {
        self.archive_seen_at = (self.clock)();
        self.archive_retry_at = None;
        self.set_fallback(false, sequence);
        return Ok(ledger);
      }
      Err(error) => error,
    };
    if !self.older_than_patience(self.archive_seen_at) {
      return Err(archive_error);
    }
    let broken = !matches!(archive_error, Error::NotAvailable(_));
    if broken {
      eprintln!("follow: archive at ledger {sequence}: {archive_error}");
    }
    let ledger = self.read_fallbacks(sequence).await?;
    self.set_fallback(true, sequence);
    if broken {
      self.archive_retry_at = (self.clock)().checked_add(ARCHIVE_RETRY).ok();
    }
    Ok(ledger)
  }

  async fn read_fallbacks(&self, sequence: u32) -> Result<CheckedLedger> {
    let mut agreed: Option<CheckedLedger> = None;
    for (position, fallback) in self.fallbacks.iter().enumerate() {
      let ledger = fallback.fetch(sequence).await?;
      if ledger.omits_diagnostics {
        return Err(ledger_error(
          sequence,
          format!("rpc server {position} leaves out contract calls"),
        ));
      }
      // servers have a ledger seconds before the archive does, so taking it
      // at once would never let a recovered archive answer first
      if !self.older_than_patience(ledger.found.closed_at()?) {
        return Err(Error::NotAvailable(sequence));
      }
      if agreed.as_ref().is_some_and(|agreed| *agreed != ledger) {
        return Err(ledger_error(sequence, "rpc servers disagree"));
      }
      agreed = Some(ledger);
    }
    agreed.ok_or_else(|| ledger_error(sequence, "no rpc server is configured"))
  }

  fn older_than_patience(&self, at: Timestamp) -> bool {
    (self.clock)().duration_since(at) >= ARCHIVE_PATIENCE
  }

  fn set_fallback(&mut self, active: bool, sequence: u32) {
    if self.on_fallback == active {
      return;
    }
    self.on_fallback = active;
    if active {
      eprintln!("follow: archive stopped, reading from rpc servers since ledger {sequence}");
    } else {
      eprintln!("follow: archive is back at ledger {sequence}");
    }
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::lake::fixture;
  use std::cell::Cell;
  use std::sync::Mutex;
  use std::sync::atomic::{AtomicU32, Ordering};

  const LEDGER: u32 = 65_633_433;

  thread_local! {
    static NOW: Cell<i64> = const { Cell::new(0) };
  }

  fn now() -> Timestamp {
    Timestamp::from_second(NOW.get()).unwrap()
  }

  fn real() -> CheckedLedger {
    CheckedLedger::new(LEDGER, &fixture(LEDGER)).unwrap()
  }

  enum Answer {
    Good(Box<CheckedLedger>),
    Missing,
    Broken,
  }

  struct Fake {
    answer: Mutex<Answer>,
    calls: AtomicU32,
  }

  fn fake(answer: Answer) -> Fake {
    Fake {
      answer: Mutex::new(answer),
      calls: AtomicU32::new(0),
    }
  }

  fn good() -> Fake {
    fake(Answer::Good(Box::new(real())))
  }

  impl Fetch for Fake {
    async fn fetch(&self, sequence: u32) -> Result<CheckedLedger> {
      self.calls.fetch_add(1, Ordering::Relaxed);
      match &*self.answer.lock().unwrap() {
        Answer::Good(ledger) => Ok((**ledger).clone()),
        Answer::Missing => Err(Error::NotAvailable(sequence)),
        Answer::Broken => Err(ledger_error(sequence, "timed out")),
      }
    }
  }

  // the archive was last seen `silent` seconds ago and the ledger is a day old
  fn stopped(silent: i64, archive: Fake, fallbacks: Vec<Fake>) -> Source<Fake, Fake> {
    let closed = real().found.closed_at().unwrap().as_second();
    NOW.set(closed + 86_400 - silent);
    let source = Source::new(archive, fallbacks, now);
    NOW.set(closed + 86_400);
    source
  }

  #[tokio::test]
  async fn waits_before_using_fallbacks() {
    let mut source = stopped(60, fake(Answer::Missing), vec![good(), good()]);
    assert!(matches!(
      source.read(LEDGER).await,
      Err(Error::NotAvailable(_))
    ));
    assert_eq!(source.fallbacks[0].calls.load(Ordering::Relaxed), 0);
  }

  #[tokio::test]
  async fn reads_agreeing_fallbacks_then_returns_to_the_archive() {
    let mut source = stopped(3600, fake(Answer::Missing), vec![good(), good()]);
    assert_eq!(source.read(LEDGER).await.unwrap(), real());
    assert!(source.on_fallback);
    *source.archive.answer.lock().unwrap() = Answer::Good(Box::new(real()));
    source.read(LEDGER).await.unwrap();
    assert!(!source.on_fallback);
  }

  #[tokio::test]
  async fn does_not_wait_for_a_broken_archive_on_every_ledger() {
    let mut source = stopped(3600, fake(Answer::Broken), vec![good(), good()]);
    source.read(LEDGER).await.unwrap();
    source.read(LEDGER).await.unwrap();
    assert_eq!(source.archive.calls.load(Ordering::Relaxed), 1);
    *source.archive.answer.lock().unwrap() = Answer::Good(Box::new(real()));
    NOW.set(NOW.get() + 300);
    source.read(LEDGER).await.unwrap();
    assert!(!source.on_fallback);
  }

  #[tokio::test]
  async fn leaves_fresh_ledgers_to_the_archive() {
    let mut source = stopped(3600, fake(Answer::Missing), vec![good(), good()]);
    source.archive_seen_at = Timestamp::UNIX_EPOCH;
    let closed = real().found.closed_at().unwrap().as_second();
    NOW.set(closed + 10);
    assert!(matches!(
      source.read(LEDGER).await,
      Err(Error::NotAvailable(_))
    ));
    NOW.set(closed + 120);
    source.read(LEDGER).await.unwrap();
  }

  #[tokio::test]
  async fn refuses_doubtful_fallbacks() {
    let mut changed = real();
    changed.found.calls.pop();
    let mut silent = real();
    silent.omits_diagnostics = true;
    for second in [
      Answer::Good(Box::new(changed)),
      Answer::Good(Box::new(silent)),
      Answer::Broken,
    ] {
      let mut source = stopped(3600, fake(Answer::Missing), vec![good(), fake(second)]);
      let error = source.read(LEDGER).await.unwrap_err();
      assert!(!matches!(error, Error::NotAvailable(_)), "{error}");
    }
  }
}
