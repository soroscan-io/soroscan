use std::ops::Range;

use crate::error::Result;
use crate::history::manifest::Segment;
use crate::history::store::Store;

/// A lookup has to ask every segment, so small ones become large. From the
/// oldest on they form a group until it holds this many transactions. That
/// depends on the ledgers alone, and each transaction is written again once.
pub const TRANSACTIONS_PER_GROUP: u64 = 400_000_000;

/// Merges every group that is full, whatever is left over waits. It ends
/// because each step leaves fewer segments.
pub fn merge_all(mut store: Store, transactions_per_group: u64) -> Result<Store> {
  while let Some(group) = next(&store.manifest().segments, transactions_per_group) {
    store = store.merge(group)?;
  }
  Ok(store)
}

// the first full group that is not one segment yet
fn next(segments: &[Segment], transactions_per_group: u64) -> Option<Range<usize>> {
  let mut start = 0usize;
  let mut transactions = 0u64;
  for (end, segment) in (1usize..).zip(segments) {
    transactions = transactions.saturating_add(segment.counts.transactions);
    if transactions < transactions_per_group {
      continue;
    }
    if end.saturating_sub(start) > 1 {
      return Some(start..end);
    }
    start = end;
    transactions = 0;
  }
  None
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::chain::Link;
  use crate::history::file::tests::Folder;
  use crate::history::sample::{ledgers, parts, reopened, store, with_failures};
  use proptest::prelude::*;

  // the groups that a merge finds one after the other, each one segment then
  fn merged(transactions: &[u64], per_group: u64) -> Vec<u64> {
    let segment = |transactions: &u64| {
      let mut segment = Segment::new(Link::GENESIS, Link::GENESIS);
      segment.counts.transactions = *transactions;
      segment
    };
    let mut segments: Vec<Segment> = transactions.iter().map(segment).collect();
    while let Some(group) = next(&segments, per_group) {
      let one = Segment::joined(&segments[group.clone()]).unwrap();
      segments.splice(group, [one]);
    }
    segments
      .iter()
      .map(|segment| segment.counts.transactions)
      .collect()
  }

  #[test]
  fn a_group_ends_where_it_is_full() {
    assert!(merged(&[], 10).is_empty());
    assert_eq!(merged(&[4, 5], 10), [4, 5]);
    assert_eq!(merged(&[4, 5, 1], 10), [10]);
    assert_eq!(merged(&[4, 5, 9, 2, 3], 10), [18, 2, 3]);
    assert_eq!(merged(&[10, 4, 0, 6, 11, 9], 10), [10, 10, 11, 9]);
    assert_eq!(merged(&[0, 0, 0, 10, 0, 0], 10), [10, 0, 0]);
    assert_eq!(
      merged(&[u64::MAX, u64::MAX], u64::MAX),
      [u64::MAX, u64::MAX]
    );
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(8))]
    #[test]
    fn the_files_are_the_same_whenever_a_merge_ran(
      ledgers in ledgers().prop_map(with_failures),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 2..9),
      merges in prop::collection::vec(any::<bool>(), 10),
      groups in 1u64..5,
    ) {
      let parts = parts(&ledgers, &cuts);
      let transactions: usize = ledgers.iter().map(|ledger| ledger.transactions.len()).sum();
      let per_group = u64::try_from(transactions).unwrap() / groups;
      let once = Folder::create();
      store(once.path(), &parts, false);
      merge_all(reopened(once.path()), per_group).unwrap();

      let often = Folder::create();
      for (part, merge) in parts.iter().zip(merges) {
        store(often.path(), &[part], false);
        if merge {
          merge_all(reopened(often.path()), per_group).unwrap();
        }
      }
      merge_all(reopened(often.path()), per_group).unwrap();
      prop_assert!(once.files() == often.files());
    }
  }
}
