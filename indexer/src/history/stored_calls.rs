use std::collections::BTreeMap;
use std::ops::Range;
use std::path::Path;

use foldhash::HashMap;
use jiff::Timestamp;
use stellar_strkey::Contract;

use crate::error::{Error, Result, ledger_error};
use crate::extract::moment;
use crate::history::calls::{contract_of, function_of, rows_of};
use crate::history::coverage::covering;
use crate::history::dictionary::Names;
use crate::history::hashes::{HashEntry, HashReader};
use crate::history::manifest::{Manifest, Segment};
use crate::history::rows::{RowReader, StoredRow};
use crate::history::times::Times;

// The network runs these itself when a transaction creates a contract. The
// index has the transaction, but it is no call there.
const RUN_BY_NETWORK: [&[u8]; 3] = [b"__check_auth", b"__constructor", b"init_asset"];

/// A call that a database has, with the ids of that database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredCall {
  pub ledger: u32,
  pub closed_at: Timestamp,
  pub contract: i32,
  pub function: i32,
  pub hash: [u8; 32],
}

/// The ids that a database gave to contracts and functions.
#[derive(Debug, Default)]
pub struct StoredNames {
  pub contracts: HashMap<[u8; 32], i32>,
  pub functions: HashMap<Vec<u8>, i32>,
}

impl StoredNames {
  // for a message, so nobody waits for the search
  fn describe(&self, contract: i32, function: i32) -> String {
    let mut contracts = self.contracts.iter();
    let mut functions = self.functions.iter();
    let contract = contracts.find(|(_, id)| **id == contract);
    let function = functions.find(|(_, id)| **id == function);
    let contract = contract.map(|(contract, _)| format!("{}", Contract(*contract)));
    let function = function.map(|(function, _)| function.escape_ascii().to_string());
    let unknown = || "an unknown one".to_owned();
    format!(
      "{} on {}",
      function.unwrap_or_else(unknown),
      contract.unwrap_or_else(unknown)
    )
  }
}

// in the order in which they are compared
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Call {
  ledger: u32,
  contract: i32,
  function: i32,
}

/// All calls that a database has of some ledgers in a row, to be compared with
/// an index.
pub struct StoredCalls {
  ledgers: Range<u32>,
  // when each of the ledgers closed
  closed: Vec<Timestamp>,
  calls: Vec<Call>,
  // with ledgers that are counted from the first one
  hashes: Vec<HashEntry>,
}

impl StoredCalls {
  /// Takes the calls of these ledgers, which the index must have.
  pub fn of(ledgers: Range<u32>, times: &Times) -> Result<Self> {
    let closed = times.closed(&ledgers)?;
    Ok(Self {
      closed: closed.into_iter().map(moment).collect::<Result<_>>()?,
      ledgers,
      calls: Vec::new(),
      hashes: Vec::new(),
    })
  }

  /// Fails when the ledger is another one, or closed at another time.
  pub fn add(&mut self, call: &StoredCall) -> Result<()> {
    let place = call.ledger.checked_sub(self.ledgers.start);
    let closed_at = place.and_then(|place| self.closed.get(usize::try_from(place).ok()?));
    let (Some(place), Some(closed_at)) = (place, closed_at) else {
      let reason = "a call is stored that closed at the time of other ledgers";
      return Err(ledger_error(call.ledger, reason));
    };
    if *closed_at != call.closed_at {
      let reason = format!(
        "closed at {closed_at}, but a call of it is stored with {}",
        call.closed_at
      );
      return Err(ledger_error(call.ledger, reason));
    }
    self.calls.push(Call {
      ledger: call.ledger,
      contract: call.contract,
      function: call.function,
    });
    self.hashes.push(HashEntry::new(&call.hash, place));
    Ok(())
  }

  pub fn count(&self) -> usize {
    self.calls.len()
  }

  /// Fails unless the index has every one of them in its ledger, with its
  /// contract, function and hash, and unless they are all that succeeded there.
  /// Tells how many of them the network had started itself.
  pub fn compare(mut self, folder: &Path, names: &StoredNames) -> Result<usize> {
    self.calls.sort_unstable();
    self.hashes.sort_unstable();
    let manifest = Manifest::existing(folder)?;
    let last = self.ledgers.end.saturating_sub(1);
    let segments = covering(&manifest, self.ledgers.start, last)?.iter();
    // a merge can delete the files of a segment that is not open yet
    let parts = segments.map(|segment| Part::open(folder, &manifest, segment));
    let parts = parts.collect::<Result<Vec<_>>>()?;
    let mut by_network = 0usize;
    for part in &parts {
      by_network = by_network.saturating_add(self.compare_calls(part, names)?);
      self.find_hashes(part)?;
    }
    Ok(by_network)
  }

  // the ledgers of this part that are asked for
  fn ledgers_in(&self, part: &Part) -> Range<u32> {
    let end = part.last_ledger.saturating_add(1).min(self.ledgers.end);
    part.first_ledger.max(self.ledgers.start)..end
  }

  fn compare_calls(&self, part: &Part, names: &StoredNames) -> Result<usize> {
    let ledgers = self.ledgers_in(part);
    let rows = rows_of(&part.rows, ledgers.start, ledgers.end.saturating_sub(1))?;
    let mut rows = rows.peekable();
    let mut comparison = Comparison::new(names, &part.names);
    let before = |calls: &[Call], ledger| calls.partition_point(|call| call.ledger < ledger);
    let (_, mut calls) = self.calls.split_at(before(&self.calls, ledgers.start));
    for ledger in ledgers {
      let is_own = |row: &Result<(u32, StoredRow)>| {
        let row = row.as_ref();
        row.map_or(true, |(_, row)| row.position.ledger == ledger)
      };
      while let Some(row) = rows.next_if(is_own) {
        comparison.count(&row?.1)?;
      }
      let (own, later) = calls.split_at(before(calls, ledger.saturating_add(1)));
      comparison.close(ledger, own)?;
      calls = later;
    }
    Ok(comparison.by_network)
  }

  fn find_hashes(&self, part: &Part) -> Result<()> {
    let ledgers = self.ledgers_in(part);
    let mut finder = part.hashes.finder();
    for entry in &self.hashes {
      let ledger = self.ledgers.start.saturating_add(entry.ledger());
      let in_part = entry.with_ledger(ledger.saturating_sub(part.first_ledger));
      if ledgers.contains(&ledger) && !finder.finds(in_part)? {
        let reason = "the index does not find the hash of a stored call";
        return Err(ledger_error(ledger, reason));
      }
    }
    Ok(())
  }
}

/// A segment as far as calls are compared with it.
struct Part {
  first_ledger: u32,
  last_ledger: u32,
  rows: RowReader,
  hashes: HashReader,
  names: Names,
}

impl Part {
  fn open(folder: &Path, manifest: &Manifest, segment: &Segment) -> Result<Self> {
    let names = manifest.names_folder(folder, &segment.folder(folder));
    Ok(Self {
      first_ledger: segment.first_ledger,
      last_ledger: segment.last_ledger,
      rows: segment.open(folder, RowReader::open)?,
      hashes: segment.open(folder, HashReader::open)?,
      names: Names::open(&names, segment.pages())?,
    })
  }
}

/// The calls of one contract and function that the index has in a ledger.
#[derive(Debug, Default, Clone, Copy)]
struct Asked {
  succeeded: usize,
  failed: usize,
}

struct Comparison<'a> {
  stored: &'a StoredNames,
  indexed: &'a Names,
  // ids of the database by those of the index, None when it has none
  contracts: HashMap<u32, Option<i32>>,
  functions: HashMap<u32, Option<i32>>,
  // of the ledger that is being read, by contract and function
  asked: BTreeMap<(i32, i32), Asked>,
  by_network: usize,
}

impl<'a> Comparison<'a> {
  fn new(stored: &'a StoredNames, indexed: &'a Names) -> Self {
    Self {
      stored,
      indexed,
      contracts: HashMap::default(),
      functions: HashMap::default(),
      asked: BTreeMap::new(),
      by_network: 0,
    }
  }

  fn count(&mut self, row: &StoredRow) -> Result<()> {
    let Some(contract) = row.called() else {
      return Ok(());
    };
    let function = function_of(row)?;
    let ids = (self.contract(contract)?, self.function(function)?);
    let (Some(contract_id), Some(function_id)) = ids else {
      if row.shape.succeeded {
        let contract = Contract(contract_of(self.indexed.address(contract)?)?);
        let function = self.indexed.function(function)?.0;
        let function = function.escape_ascii();
        let reason = format!("the call of {function} on {contract} is not stored");
        return Err(ledger_error(row.position.ledger, reason));
      }
      return Ok(());
    };
    let asked = self.asked.entry((contract_id, function_id)).or_default();
    let count = if row.shape.succeeded {
      &mut asked.succeeded
    } else {
      &mut asked.failed
    };
    *count = count.saturating_add(1);
    Ok(())
  }

  fn contract(&mut self, id: u32) -> Result<Option<i32>> {
    if let Some(known) = self.contracts.get(&id) {
      return Ok(*known);
    }
    let contract = contract_of(self.indexed.address(id)?)?;
    let stored = self.stored.contracts.get(&contract).copied();
    self.contracts.insert(id, stored);
    Ok(stored)
  }

  fn function(&mut self, id: u32) -> Result<Option<i32>> {
    if let Some(known) = self.functions.get(&id) {
      return Ok(*known);
    }
    let function = self.indexed.function(id)?.0;
    let stored = self.stored.functions.get(&function).copied();
    self.functions.insert(id, stored);
    Ok(stored)
  }

  /// Compares the calls of a ledger whose rows were all counted. A call that
  /// failed before its contract ran is in the index alone.
  fn close(&mut self, ledger: u32, calls: &[Call]) -> Result<()> {
    let mut asked = std::mem::take(&mut self.asked);
    for same in calls.chunk_by(|one, other| one == other) {
      let Some(call) = same.first() else {
        continue;
      };
      let key = (call.contract, call.function);
      let own = asked.remove(&key).unwrap_or_default();
      let more = same
        .len()
        .saturating_sub(own.succeeded.saturating_add(own.failed));
      if same.len() < own.succeeded || (more > 0 && !self.is_run_by_network(call.function)) {
        return Err(self.different(ledger, key, same.len(), own));
      }
      self.by_network = self.by_network.saturating_add(more);
    }
    match asked.into_iter().find(|(_, own)| own.succeeded > 0) {
      Some((key, own)) => Err(self.different(ledger, key, 0, own)),
      None => Ok(()),
    }
  }

  fn is_run_by_network(&self, function: i32) -> bool {
    let known = |name: &&[u8]| self.stored.functions.get(*name) == Some(&function);
    RUN_BY_NETWORK.iter().any(known)
  }

  fn different(
    &self,
    ledger: u32,
    (contract, function): (i32, i32),
    stored: usize,
    Asked { succeeded, failed }: Asked,
  ) -> Error {
    let reason = format!(
      "calls of {}: {stored} are stored, the index has {succeeded} that succeeded and {failed} that failed",
      self.stored.describe(contract, function)
    );
    ledger_error(ledger, reason)
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::sample::{ledgers, parts, some_ledgers, store};
  use proptest::prelude::*;
  use proptest::sample::Index;
  use std::collections::BTreeSet;

  /// A call as somebody would write it down who knows nothing of ids.
  #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
  struct Told {
    ledger: u32,
    contract: [u8; 32],
    function: Vec<u8>,
    hash: [u8; 32],
  }

  type Group = (u32, [u8; 32], Vec<u8>);

  fn told(ledgers: &[LedgerFacts], succeeded: bool) -> Vec<Told> {
    let mut out = Vec::new();
    for ledger in ledgers {
      for transaction in &ledger.transactions {
        if let Some((contract, function)) = transaction.called()
          && transaction.row.succeeded == succeeded
        {
          out.push(Told {
            ledger: ledger.sequence,
            contract,
            function: function.to_vec(),
            hash: transaction.hash,
          });
        }
      }
    }
    out
  }

  // what the comparison promises, in the plainest way to say it
  fn is_right(ledgers: &[LedgerFacts], stored: &[Told]) -> bool {
    let hashes: BTreeSet<(u32, [u8; 32])> = ledgers
      .iter()
      .flat_map(|ledger| {
        let hashes = ledger.transactions.iter();
        hashes.map(|transaction| (ledger.sequence, transaction.hash))
      })
      .collect();
    let group = |call: &Told| -> Group { (call.ledger, call.contract, call.function.clone()) };
    let count = |calls: &[Told], wanted: &Group| {
      let own = calls.iter().filter(|call| group(call) == *wanted);
      own.count()
    };
    let (succeeded, failed) = (told(ledgers, true), told(ledgers, false));
    let groups: BTreeSet<Group> = stored.iter().chain(&succeeded).map(group).collect();
    let is_known = |call: &Told| hashes.contains(&(call.ledger, call.hash));
    stored.iter().all(is_known)
      && groups.iter().all(|group| {
        let least = count(&succeeded, group);
        let most = least + count(&failed, group);
        let by_network = ["__constructor", "__check_auth", "init_asset"];
        let is_free = by_network.map(str::as_bytes).contains(&group.2.as_slice());
        let count = count(stored, group);
        count >= least && (count <= most || is_free)
      })
  }

  // ids as a database gives them, in no order that means anything
  fn names(stored: &[Told]) -> StoredNames {
    let ids = |count: i32| (1..=count).rev().map(|id| id * 7);
    let contracts: BTreeSet<[u8; 32]> = stored.iter().map(|call| call.contract).collect();
    let functions: BTreeSet<Vec<u8>> = stored.iter().map(|call| call.function.clone()).collect();
    StoredNames {
      contracts: contracts.into_iter().zip(ids(100)).collect(),
      functions: functions.into_iter().zip(ids(100)).collect(),
    }
  }

  fn closed_at(ledgers: &[LedgerFacts], sequence: u32) -> Timestamp {
    let own = ledgers.iter().find(|ledger| ledger.sequence == sequence);
    moment(own.map_or(5, |ledger| ledger.close_time)).unwrap()
  }

  fn range(ledgers: &[LedgerFacts]) -> Range<u32> {
    ledgers[0].sequence..ledgers[ledgers.len() - 1].sequence + 1
  }

  fn compared(folder: &Folder, ledgers: &[LedgerFacts], stored: &[Told]) -> Result<usize> {
    let names = names(stored);
    let times = Times::open(folder.path()).unwrap();
    let mut calls = StoredCalls::of(range(ledgers), &times).unwrap();
    for call in stored {
      calls.add(&StoredCall {
        ledger: call.ledger,
        closed_at: closed_at(ledgers, call.ledger),
        contract: names.contracts[&call.contract],
        function: names.functions[&call.function],
        hash: call.hash,
      })?;
    }
    assert_eq!(calls.count(), stored.len());
    calls.compare(folder.path(), &names)
  }

  fn refused(folder: &Folder, ledgers: &[LedgerFacts], stored: &[Told]) -> String {
    assert!(!is_right(ledgers, stored));
    compared(folder, ledgers, stored).unwrap_err().to_string()
  }

  // a ledger, a contract and a function with a single call, which succeeded
  fn alone(ledgers: &[LedgerFacts]) -> Told {
    let all = [told(ledgers, true), told(ledgers, false)].concat();
    let is_alone = |call: &&Told| {
      let same = |other: &&Told| {
        (other.ledger, other.contract, &other.function)
          == (call.ledger, call.contract, &call.function)
      };
      all.iter().filter(same).count() == 1
    };
    let succeeded = told(ledgers, true);
    succeeded.iter().find(is_alone).unwrap().clone()
  }

  #[test]
  fn each_kind_of_difference_is_found_and_named() {
    let ledgers = some_ledgers();
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let all = told(&ledgers, true);
    assert!(all.len() > 200, "{}", all.len());
    assert_eq!(compared(&folder, &ledgers, &all).unwrap(), 0);
    let everything = [all.clone(), told(&ledgers, false)].concat();
    assert_eq!(compared(&folder, &ledgers, &everything).unwrap(), 0);

    let one = alone(&ledgers);
    let others = || all.iter().filter(|call| **call != one).cloned();
    let without: Vec<Told> = others().collect();
    let with = |changed: Told| others().chain([changed]).collect::<Vec<Told>>();
    let ledger = one.ledger;
    let name = format!(
      "ledger {ledger}: calls of {} on {}",
      one.function.escape_ascii(),
      Contract(one.contract)
    );
    let missing = ": 0 are stored, the index has 1 that succeeded and 0 that failed";
    let error = refused(&folder, &ledgers, &without);
    assert_eq!(error, format!("{name}{missing}"));

    let mut other = one.clone();
    other.function = b"never_called".to_vec();
    let error = refused(&folder, &ledgers, &with(other));
    assert!(
      error.starts_with(&format!("ledger {ledger}: calls of")),
      "{error}"
    );

    let mut other = one.clone();
    other.contract = [77; 32];
    let error = refused(&folder, &ledgers, &with(other));
    assert!(
      error.starts_with(&format!("ledger {ledger}: calls of")),
      "{error}"
    );

    let mut other = one.clone();
    other.hash[4] ^= 0x10; // the last bits that an index keeps
    let error = refused(&folder, &ledgers, &with(other));
    let wanted = format!("ledger {ledger}: the index does not find the hash of a stored call");
    assert_eq!(error, wanted);

    let twice = [all.clone(), vec![one.clone()]].concat();
    let error = refused(&folder, &ledgers, &twice);
    let more = ": 2 are stored, the index has 1 that succeeded and 0 that failed";
    assert_eq!(error, format!("{name}{more}"));
  }

  #[test]
  fn a_call_of_a_contract_that_the_database_does_not_know_is_missing() {
    let ledgers = some_ledgers();
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let mut stored = told(&ledgers, true);
    let first = stored[0].clone();
    stored.retain(|call| call.contract != first.contract);
    let error = refused(&folder, &ledgers, &stored);
    assert!(error.ends_with("is not stored"), "{error}");
    assert!(
      error.contains(&format!("{}", Contract(first.contract))),
      "{error}"
    );
  }

  #[test]
  fn what_the_network_ran_itself_needs_its_transaction_and_no_call() {
    let ledgers = some_ledgers();
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let creation = |ledger: &LedgerFacts| {
      let mut transactions = ledger.transactions.iter();
      let found = transactions.find(|transaction| transaction.called().is_none());
      Some((ledger.sequence, found?.hash))
    };
    let (ledger, hash) = ledgers.iter().find_map(creation).unwrap();
    for (function, is_free) in [
      ("__constructor", true),
      ("__check_auth", true),
      ("init_asset", true),
      ("init", false),
    ] {
      let mut started = Told {
        ledger,
        contract: [78; 32],
        function: function.as_bytes().to_vec(),
        hash,
      };
      let mut stored = told(&ledgers, true);
      stored.push(started.clone());
      if is_free {
        assert_eq!(compared(&folder, &ledgers, &stored).unwrap(), 1);
      } else {
        refused(&folder, &ledgers, &stored);
      }
      started.hash = [79; 32];
      stored.pop();
      stored.push(started);
      refused(&folder, &ledgers, &stored);
    }
  }

  #[test]
  fn a_call_with_another_time_or_of_another_ledger_is_refused() {
    let ledgers = some_ledgers();
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let times = Times::open(folder.path()).unwrap();
    let Range { start, end } = range(&ledgers);
    let inside = start + 1..end - 1;
    let mut calls = StoredCalls::of(inside.clone(), &times).unwrap();
    let call = |ledger, closed_at| StoredCall {
      ledger,
      closed_at,
      contract: 1,
      function: 1,
      hash: [1; 32],
    };
    for ledger in inside.clone() {
      let right = closed_at(&ledgers, ledger);
      calls.add(&call(ledger, right)).unwrap();
      for wrong in [
        closed_at(&ledgers, ledger + 1),
        right + jiff::SignedDuration::from_millis(1),
      ] {
        let error = calls.add(&call(ledger, wrong)).unwrap_err().to_string();
        assert!(error.contains(&format!("closed at {right}")), "{error}");
      }
    }
    for ledger in [0, start, end - 1, end, u32::MAX] {
      let right = closed_at(&ledgers, ledger);
      assert!(calls.add(&call(ledger, right)).is_err(), "{ledger}");
    }
    assert_eq!(calls.count(), inside.len());
  }

  #[test]
  fn ledgers_that_the_index_does_not_have_are_refused() {
    let ledgers = some_ledgers();
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let times = Times::open(folder.path()).unwrap();
    let Range { start, end } = range(&ledgers);
    for range in [start - 1..end, start..end + 1, end..end] {
      let calls = StoredCalls::of(range.clone(), &times).unwrap();
      let compared = calls.compare(folder.path(), &StoredNames::default());
      let error = compared.unwrap_err().to_string();
      assert!(error.contains("ledger"), "{range:?}: {error}");
    }
  }

  #[derive(Debug, Clone)]
  enum Change {
    Remove(Index),
    // says that it was another one, of those that there are
    Contract(Index, u8),
    Function(Index, usize),
    Hash(Index, Index),
    Ledger(Index, Index),
  }

  fn change() -> impl Strategy<Value = Change> {
    let place = any::<Index>;
    prop_oneof![
      place().prop_map(Change::Remove),
      (place(), 0..10u8).prop_map(|(place, contract)| Change::Contract(place, contract)),
      (place(), 0..4usize).prop_map(|(place, function)| Change::Function(place, function)),
      (place(), place()).prop_map(|(place, other)| Change::Hash(place, other)),
      (place(), place()).prop_map(|(place, other)| Change::Ledger(place, other)),
    ]
  }

  fn changed(stored: &mut Vec<Told>, change: &Change) {
    if stored.is_empty() {
      return;
    }
    let functions = [b"".to_vec(), b"swap".to_vec(), vec![255; 32]];
    let count = stored.len();
    match change {
      Change::Remove(place) => drop(stored.remove(place.index(count))),
      Change::Contract(place, contract) => {
        stored[place.index(count)].contract = [*contract; 32];
      }
      Change::Function(place, function) => {
        let function = functions.get(*function).cloned();
        stored[place.index(count)].function = function.unwrap_or(b"init_asset".to_vec());
      }
      Change::Hash(place, other) => {
        stored[place.index(count)].hash = stored[other.index(count)].hash;
      }
      Change::Ledger(place, other) => {
        stored[place.index(count)].ledger = stored[other.index(count)].ledger;
      }
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(96))]
    #[test]
    fn it_finds_what_the_plainest_way_finds(
      ledgers in ledgers(),
      separate in any::<bool>(),
      cuts in prop::collection::vec(any::<Index>(), 0..3),
      asked in any::<[Index; 2]>(),
      failed in prop::collection::vec(any::<bool>(), 1..9),
      changes in prop::collection::vec(change(), 0..3),
    ) {
      let folder = Folder::create();
      store(folder.path(), &parts(&ledgers, &cuts), separate);
      let mut ends = asked.map(|end| end.index(ledgers.len()));
      ends.sort_unstable();
      let ledgers = &ledgers[ends[0]..=ends[1]];
      let kept = told(ledgers, false).into_iter().zip(failed.iter().cycle());
      let kept = kept.filter_map(|(call, kept)| kept.then_some(call));
      let mut stored: Vec<Told> = told(ledgers, true).into_iter().chain(kept).collect();
      prop_assert!(is_right(ledgers, &stored));
      prop_assert_eq!(compared(&folder, ledgers, &stored).unwrap(), 0);
      for change in &changes {
        changed(&mut stored, change);
      }
      let found = compared(&folder, ledgers, &stored);
      prop_assert_eq!(found.is_ok(), is_right(ledgers, &stored), "{:?}", found);
    }
  }
}
