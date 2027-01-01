//! Follows entries of the ledger back in time.
//!
//! A ledger tells for each entry it writes what the entry held before, and
//! since when. So from what an entry holds now, one write leads to the write
//! before it, and none can be missed in between.

use std::collections::{HashMap, HashSet};

use stellar_xdr::{LedgerCloseMeta, LedgerEntry, LedgerEntryChange, LedgerKey, TransactionMeta};

use crate::error::{Result, ledger_error};
use crate::extract::transactions;

/// What an entry held before a write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Before {
  Held {
    value: Box<stellar_xdr::LedgerEntryData>,
    /// The ledger of the write before.
    since: u32,
  },
  /// It did not exist.
  Nothing,
  /// The ledger does not say it.
  Unknown,
}

/// For each entry of `wanted` that a ledger writes, what it held before that
/// ledger.
pub fn before(
  sequence: u32,
  ledger: &LedgerCloseMeta,
  wanted: &HashSet<LedgerKey>,
) -> Result<HashMap<LedgerKey, Before>> {
  let mut found = HashMap::new();
  for (_, meta) in transactions(ledger) {
    let TransactionMeta::V4(meta) = meta else {
      let reason = format!("meta {} is of an older protocol", meta.name());
      return Err(ledger_error(sequence, reason));
    };
    let of_operations = meta.operations.iter();
    let changes = meta.tx_changes_before.iter();
    let changes = changes.chain(of_operations.flat_map(|operation| operation.changes.iter()));
    for change in changes.chain(meta.tx_changes_after.iter()) {
      learn(sequence, change, wanted, &mut found);
    }
  }
  Ok(found)
}

// only the first change of an entry tells what was before the ledger
fn learn(
  sequence: u32,
  change: &LedgerEntryChange,
  wanted: &HashSet<LedgerKey>,
  found: &mut HashMap<LedgerKey, Before>,
) {
  let (entry, before): (&LedgerEntry, Before) = match change {
    LedgerEntryChange::State(entry) => {
      let since = entry.last_modified_ledger_seq;
      let value = Box::new(entry.data.clone());
      let is_older = since < sequence;
      (
        entry,
        if is_older {
          Before::Held { value, since }
        } else {
          Before::Unknown
        },
      )
    }
    LedgerEntryChange::Created(entry) => (entry, Before::Nothing),
    LedgerEntryChange::Updated(entry) | LedgerEntryChange::Restored(entry) => {
      (entry, Before::Unknown)
    }
    LedgerEntryChange::Removed(key) => {
      if wanted.contains(key) {
        found.entry(key.clone()).or_insert(Before::Unknown);
      }
      return;
    }
  };
  let key = entry.data.to_key();
  if wanted.contains(&key) {
    found.entry(key).or_insert(before);
  }
}

#[derive(Debug, Clone)]
struct Mark {
  /// A ledger that writes the entry, or any after the newest.
  write: u32,
  before: Before,
}

/// Where each entry has been followed to.
#[derive(Default)]
pub struct Trail {
  marks: HashMap<LedgerKey, Mark>,
}

impl Trail {
  /// Starts from what an entry holds now.
  pub fn start(&mut self, key: LedgerKey, now: Before) {
    let mark = Mark {
      write: u32::MAX,
      before: now,
    };
    self.marks.insert(key, mark);
  }

  /// Takes over what a ledger says. Marks only move back in time.
  pub fn apply(&mut self, sequence: u32, found: HashMap<LedgerKey, Before>) {
    for (key, before) in found {
      if let Some(mark) = self.marks.get_mut(&key)
        && sequence < mark.write
      {
        mark.write = sequence;
        mark.before = before;
      }
    }
  }

  /// The write that has to be read before anybody can say what the entry held
  /// after `ledger`. None when that is known already, or never will be.
  pub fn open(&self, key: &LedgerKey, ledger: u32) -> Option<u32> {
    match &self.marks.get(key)?.before {
      Before::Held { since, .. } => (*since > ledger).then_some(*since),
      Before::Nothing | Before::Unknown => None,
    }
  }

  /// What the entry held when `ledger` closed.
  pub fn at(&self, key: &LedgerKey, ledger: u32) -> Before {
    let mark = self.marks.get(key).filter(|mark| mark.write > ledger);
    match mark.map(|mark| &mark.before) {
      Some(Before::Held { since, .. }) if *since > ledger => Before::Unknown,
      Some(before) => before.clone(),
      None => Before::Unknown,
    }
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::lake::fixture;
  use stellar_xdr::LedgerEntryData;

  const FIRST: u32 = 65_633_432;

  /// What a ledger leaves in every contract entry that it writes.
  fn left_by(sequence: u32) -> HashMap<LedgerKey, LedgerEntryData> {
    let ledger = fixture(sequence);
    let mut left = HashMap::new();
    for (_, meta) in transactions(&ledger) {
      let TransactionMeta::V4(meta) = meta else {
        panic!("another shape");
      };
      let changes = meta.operations.iter().flat_map(|one| one.changes.iter());
      for change in changes {
        if let LedgerEntryChange::Created(entry) | LedgerEntryChange::Updated(entry) = change
          && matches!(entry.data, LedgerEntryData::ContractData(_))
        {
          left.insert(entry.data.to_key(), entry.data.clone());
        }
      }
    }
    left
  }

  #[test]
  fn a_ledger_tells_what_the_one_before_it_left() {
    let mut compared = 0;
    for sequence in [FIRST + 1, FIRST + 2] {
      let (left, now) = (left_by(sequence - 1), left_by(sequence));
      let both: HashSet<LedgerKey> = now
        .keys()
        .filter(|key| left.contains_key(key))
        .cloned()
        .collect();
      let found = before(sequence, &fixture(sequence), &both).unwrap();
      assert_eq!(found.len(), both.len());
      for (key, before) in found {
        let value = Box::new(left[&key].clone());
        let since = sequence - 1;
        assert_eq!(before, Before::Held { value, since });
        compared += 1;
      }
    }
    assert!(compared > 5, "{compared}");
  }

  #[test]
  fn an_entry_is_followed_write_by_write() {
    let last = FIRST + 2;
    let left = [FIRST, FIRST + 1, last].map(left_by);
    let mut keys = left[2].keys();
    let key = keys.find(|key| left[0].contains_key(key) && left[1].contains_key(key));
    let key = key.unwrap().clone();
    let wanted = HashSet::from([key.clone()]);
    let held = |place: usize| Before::Held {
      value: Box::new(left[place][&key].clone()),
      since: FIRST + u32::try_from(place).unwrap(),
    };
    let mut trail = Trail::default();
    trail.start(key.clone(), held(2));
    assert_eq!(trail.open(&key, last), None);
    assert_eq!(trail.at(&key, last), held(2));
    assert_eq!(trail.at(&key, last + 5), held(2));

    // nobody knows before the write is read
    assert_eq!(trail.open(&key, FIRST), Some(last));
    assert_eq!(trail.at(&key, FIRST), Before::Unknown);
    let read = |sequence| before(sequence, &fixture(sequence), &wanted).unwrap();
    trail.apply(last, read(last));
    assert_eq!(trail.at(&key, last - 1), held(1));
    assert_eq!(trail.open(&key, FIRST), Some(last - 1));
    trail.apply(last - 1, read(last - 1));
    assert_eq!(trail.at(&key, FIRST), held(0));

    // a later ledger changes nothing, and what lies after the mark is gone
    trail.apply(last, read(last));
    assert_eq!(trail.at(&key, FIRST), held(0));
    assert_eq!(trail.at(&key, last), Before::Unknown);
  }

  #[test]
  fn an_entry_that_was_made_held_nothing_before() {
    let ledger = fixture(FIRST + 1);
    let made = transactions(&ledger).into_iter().find_map(|(_, meta)| {
      let TransactionMeta::V4(meta) = meta else {
        panic!("another shape");
      };
      let mut changes = meta.operations.iter().flat_map(|one| one.changes.iter());
      changes.find_map(|change| match change {
        LedgerEntryChange::Created(entry) => Some(entry.data.to_key()),
        LedgerEntryChange::State(_)
        | LedgerEntryChange::Updated(_)
        | LedgerEntryChange::Restored(_)
        | LedgerEntryChange::Removed(_) => None,
      })
    });
    let key = made.unwrap();
    let wanted = HashSet::from([key.clone()]);
    let found = before(FIRST + 1, &ledger, &wanted).unwrap();
    assert_eq!(found[&key], Before::Nothing);
  }
}
