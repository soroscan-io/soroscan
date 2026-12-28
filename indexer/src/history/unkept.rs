use std::time::Duration;

use futures_util::StreamExt;
use futures_util::stream;
use tokio::sync::Semaphore;
use tokio::time::{Instant, timeout_at};

use crate::error::{Result, ledger_error};
use crate::history::index::{Call, KeptCall};
use crate::history::ledger::LedgerFacts;
use crate::history::reader::SingleLedgers;
use crate::history::rows::Position;

// for everybody together, so that no crowd makes a crowd at the archive
const DOWNLOADS: usize = 16;

/// Where a ledger can be read again.
pub trait Ledgers: Send + Sync {
  fn facts(&self, sequence: u32) -> impl Future<Output = Result<LedgerFacts>> + Send;
}

impl Ledgers for SingleLedgers {
  async fn facts(&self, sequence: u32) -> Result<LedgerFacts> {
    self.read(sequence).await
  }
}

/// A call with everything that an answer says about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WholeCall {
  pub position: Position,
  pub close_time: u64,
  pub function: Vec<u8>,
  pub kept: KeptCall,
}

/// Reads what the index does not keep of older calls: hash, fee and arguments.
pub struct Unkept<L> {
  ledgers: L,
  downloads: Semaphore,
}

impl<L: Ledgers> Unkept<L> {
  pub fn new(ledgers: L) -> Self {
    Self {
      ledgers,
      downloads: Semaphore::new(DOWNLOADS),
    }
  }

  /// Completes calls of a contract that are in the order of their ledgers.
  /// They end before the first ledger that fails or takes too long.
  pub async fn complete(
    &self,
    contract: [u8; 32],
    calls: Vec<Call>,
    patience: Duration,
  ) -> Vec<WholeCall> {
    let now = Instant::now();
    let end = now.checked_add(patience).unwrap_or(now);
    let mut ledgers = Vec::new();
    for calls in calls.chunk_by(|one, other| one.position.ledger == other.position.ledger) {
      ledgers.push(self.of_one_ledger(contract, calls));
    }
    let mut ledgers = stream::iter(ledgers).buffered(DOWNLOADS);
    let mut whole = Vec::with_capacity(calls.len());
    while let Ok(Some(calls)) = timeout_at(end, ledgers.next()).await {
      match calls {
        Ok(calls) => whole.extend(calls),
        Err(error) => {
          eprintln!("api: history: {error}");
          break;
        }
      }
    }
    whole
  }

  async fn of_one_ledger(&self, contract: [u8; 32], calls: &[Call]) -> Result<Vec<WholeCall>> {
    let missing = calls.iter().find(|call| call.kept.is_none());
    let facts = match missing {
      Some(call) => Some(self.download(call.position.ledger).await?),
      None => None,
    };
    let whole = calls.iter().map(|call| {
      let kept = call.kept.clone();
      let kept = kept.or_else(|| read_again(facts.as_ref()?, contract, call));
      let ledger = call.position.ledger;
      Ok(WholeCall {
        position: call.position,
        close_time: call.close_time,
        function: call.function.clone(),
        kept: kept.ok_or_else(|| ledger_error(ledger, "has another call than the index says"))?,
      })
    });
    whole.collect()
  }

  async fn download(&self, ledger: u32) -> Result<LedgerFacts> {
    let _permit = self.downloads.acquire().await;
    self.ledgers.facts(ledger).await
  }
}

fn read_again(ledger: &LedgerFacts, contract: [u8; 32], call: &Call) -> Option<KeptCall> {
  let place = usize::try_from(call.position.place).ok()?;
  let transaction = ledger.transactions.get(place)?;
  let is_same = transaction.called() == Some((contract, &call.function));
  Some(KeptCall {
    hash: transaction.hash,
    fee: transaction.fee,
    arguments: transaction.arguments.clone().filter(|_| is_same)?,
  })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
pub mod fake {
  use super::*;
  use crate::error::Error;
  use std::collections::HashMap;
  use std::sync::Mutex;
  use std::sync::atomic::{AtomicUsize, Ordering};
  use tokio::time::sleep;

  /// Has made-up ledgers. Each one answers only from its last try on.
  #[derive(Default)]
  pub struct Archive {
    pub ledgers: HashMap<u32, LedgerFacts>,
    /// How often a ledger fails at first.
    pub failures: HashMap<u32, usize>,
    pub delay: Duration,
    pub open: AtomicUsize,
    pub most_at_once: AtomicUsize,
    pub asked: Mutex<Vec<u32>>,
  }

  impl Archive {
    pub fn new(ledgers: &[LedgerFacts]) -> Self {
      let ledgers = ledgers.iter().cloned();
      Self {
        ledgers: ledgers.map(|ledger| (ledger.sequence, ledger)).collect(),
        ..Self::default()
      }
    }
  }

  impl Ledgers for Archive {
    async fn facts(&self, sequence: u32) -> Result<LedgerFacts> {
      let before = {
        let mut asked = self.asked.lock().unwrap();
        let before = asked.iter().filter(|ledger| **ledger == sequence).count();
        asked.push(sequence);
        before
      };
      let open = self.open.fetch_add(1, Ordering::SeqCst) + 1;
      self.most_at_once.fetch_max(open, Ordering::SeqCst);
      sleep(self.delay).await;
      self.open.fetch_sub(1, Ordering::SeqCst);
      if self
        .failures
        .get(&sequence)
        .is_some_and(|times| before < *times)
      {
        return Err(ledger_error(sequence, "answered 503"));
      }
      let ledger = self.ledgers.get(&sequence).cloned();
      ledger.ok_or(Error::NotAvailable(sequence))
    }
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::fake::Archive;
  use super::*;
  use crate::history::model::{Address, Kind, Listing};
  use crate::history::sample::{ledgers, some_ledgers, transaction_of};
  use futures_util::future::join_all;
  use proptest::prelude::*;
  use std::collections::BTreeSet;
  use std::sync::atomic::Ordering;
  use tokio::runtime::Runtime;

  const CONTRACT: [u8; 32] = [3; 32];
  const LONG: Duration = Duration::from_secs(600);

  // the newest first
  fn calls_in(ledgers: &[LedgerFacts]) -> Vec<WholeCall> {
    let mut calls = Vec::new();
    for ledger in ledgers {
      for (place, transaction) in (0..).zip(&ledger.transactions) {
        let Some((CONTRACT, function)) = transaction.called() else {
          continue;
        };
        calls.push(WholeCall {
          position: Position {
            ledger: ledger.sequence,
            place,
          },
          close_time: ledger.close_time,
          function: function.to_vec(),
          kept: KeptCall {
            hash: transaction.hash,
            fee: transaction.fee,
            arguments: transaction.arguments.clone().unwrap(),
          },
        });
      }
    }
    calls.reverse();
    calls
  }

  // as the index has it
  fn known(call: &WholeCall, is_kept: bool) -> Call {
    Call {
      position: call.position,
      close_time: call.close_time,
      function: call.function.clone(),
      kept: is_kept.then(|| call.kept.clone()),
    }
  }

  fn all_unkept(calls: &[WholeCall]) -> Vec<Call> {
    calls.iter().map(|call| known(call, false)).collect()
  }

  // one call in each
  fn many_ledgers(count: u32) -> Vec<LedgerFacts> {
    let mut call = transaction_of(Address::Account([1; 32]), Listing::Always);
    call.row.kind = Kind::ContractCall;
    call.row.other = Some(Address::Contract(CONTRACT));
    call.row.function = Some(b"swap".to_vec());
    call.arguments = Some(b"arguments".to_vec());
    let ledger = LedgerFacts {
      transactions: vec![call],
      ..some_ledgers()[0].clone()
    };
    let ledger = |sequence| LedgerFacts {
      sequence,
      ..ledger.clone()
    };
    (1..=count).map(ledger).collect()
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]
    #[test]
    fn a_call_gets_what_its_ledger_says(
      ledgers in ledgers(),
      kept in prop::collection::vec(any::<bool>(), 2000),
      failing in prop::option::of(any::<prop::sample::Index>()),
    ) {
      let wanted = calls_in(&ledgers);
      let calls: Vec<Call> = wanted.iter().zip(kept).map(|(call, kept)| known(call, kept)).collect();
      let unkept = calls.iter().filter(|call| call.kept.is_none());
      let missing: BTreeSet<u32> = unkept.map(|call| call.position.ledger).collect();
      let mut archive = Archive::new(&ledgers);
      let failing = failing.filter(|_| !missing.is_empty());
      let failing = failing.map(|at| *Vec::from_iter(&missing)[at.index(missing.len())]);
      archive.failures.extend(failing.map(|ledger| (ledger, usize::MAX)));

      let unkept = Unkept::new(archive);
      let whole = Runtime::new().unwrap().block_on(unkept.complete(CONTRACT, calls, LONG));
      let before = |call: &&WholeCall| failing.is_none_or(|ledger| call.position.ledger > ledger);
      let wanted: Vec<WholeCall> = wanted.iter().filter(before).cloned().collect();
      prop_assert_eq!(whole, wanted);
      let asked = unkept.ledgers.asked.lock().unwrap().clone();
      let once = BTreeSet::from_iter(asked.iter().copied());
      prop_assert_eq!(once.len(), asked.len());
      prop_assert!(once == missing || (failing.is_some() && once.is_subset(&missing)));
    }
  }

  #[tokio::test]
  async fn a_ledger_with_another_call_there_ends_the_list() {
    let ledgers = many_ledgers(9);
    let calls = calls_in(&ledgers);
    let edits: [fn(&mut LedgerFacts); 4] = [
      |ledger| ledger.transactions.clear(),
      |ledger| ledger.transactions[0].row.other = Some(Address::Contract([4; 32])),
      |ledger| ledger.transactions[0].row.function = Some(b"swop".to_vec()),
      |ledger| ledger.transactions[0].arguments = None,
    ];
    for edit in edits {
      let mut other = ledgers.clone();
      edit(&mut other[4]);
      let unkept = Unkept::new(Archive::new(&other));
      let whole = unkept.complete(CONTRACT, all_unkept(&calls), LONG).await;
      assert_eq!(whole, calls[..4]);
    }
  }

  #[tokio::test(start_paused = true)]
  async fn the_list_ends_when_the_time_is_over() {
    let ledgers = many_ledgers(40);
    let calls = calls_in(&ledgers);
    let mut archive = Archive::new(&ledgers);
    archive.delay = Duration::from_secs(3);
    let unkept = Unkept::new(archive);
    let start = Instant::now();
    let patience = Duration::from_secs(8);
    let whole = unkept
      .complete(CONTRACT, all_unkept(&calls), patience)
      .await;
    assert_eq!(whole, calls[..2 * DOWNLOADS]);
    assert_eq!(start.elapsed(), patience);
  }

  #[tokio::test(start_paused = true)]
  async fn everybody_together_starts_no_more_than_16_downloads() {
    let ledgers = many_ledgers(30);
    let calls = calls_in(&ledgers);
    let mut archive = Archive::new(&ledgers);
    archive.delay = Duration::from_secs(1);
    let unkept = Unkept::new(archive);
    let ask = || unkept.complete(CONTRACT, all_unkept(&calls), LONG);
    for whole in join_all((0..5).map(|_| ask())).await {
      assert_eq!(whole, calls);
    }
    let most = unkept.ledgers.most_at_once.load(Ordering::SeqCst);
    assert_eq!(most, 16);

    // whoever leaves gives the places back
    let _ = tokio::time::timeout(Duration::from_millis(1), ask()).await;
    assert_eq!(unkept.downloads.available_permits(), 16);
  }
}
