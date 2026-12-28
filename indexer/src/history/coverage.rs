use std::path::Path;

use crate::error::{Error, Result};
use crate::history::dictionary::Dictionaries;
use crate::history::manifest::{Manifest, Segment};

/// The segments with the ledgers from `first` to `last`, in their order. Fails
/// unless every one of these ledgers is in exactly one segment.
pub fn covering(manifest: &Manifest, first: u32, last: u32) -> Result<&[Segment]> {
  if first > last {
    let reason = format!("ledger {first} comes after ledger {last}");
    return Err(Error::Usage(reason));
  }
  let missing = |ledger: u64| {
    let reason = format!("the index has no ledger {ledger}, asked for were {first} to {last}");
    Err(Error::Usage(reason))
  };
  let segments = manifest.segments.as_slice();
  let start = segments.partition_point(|segment| segment.last_ledger < first);
  let end = segments.partition_point(|segment| segment.first_ledger <= last);
  let covering = segments.get(start..end).unwrap_or_default();
  // the segments so far hold every ledger from `first` to the one before `next`
  let mut next = u64::from(first);
  for segment in covering {
    let starts = u64::from(segment.first_ledger.max(first));
    if starts > next {
      return missing(next);
    }
    if starts < next {
      let reason = format!("the index has ledger {starts} in two segments");
      return Err(Error::Unexpected(reason));
    }
    next = u64::from(segment.last_ledger).saturating_add(1);
  }
  if next <= u64::from(last) {
    return missing(next);
  }
  Ok(covering)
}

/// The names behind the ids of these segments, which must share them. Shared
/// names only grow, so those of the last segment are enough for all.
pub fn names_of(folder: &Path, manifest: &Manifest, segments: &[Segment]) -> Result<Dictionaries> {
  let last = segments
    .last()
    .ok_or_else(|| Error::Unexpected("no segment to read names for".to_owned()))?;
  let names = manifest.names_folder(folder, &last.folder(folder));
  Dictionaries::open(&names, last.pages())
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::chain::Link;

  fn index(segments: &[(u32, u32)]) -> Manifest {
    let mut manifest = Manifest::new(false);
    for (first, last) in segments {
      let link = |sequence| Link {
        sequence,
        ..Link::GENESIS
      };
      manifest.add(Segment::new(link(*first), link(*last)));
    }
    manifest
  }

  fn covered(segments: &[(u32, u32)], first: u32, last: u32) -> Result<Vec<u32>> {
    let manifest = index(segments);
    let covering = covering(&manifest, first, last)?;
    Ok(
      covering
        .iter()
        .map(|segment| segment.first_ledger)
        .collect(),
    )
  }

  #[test]
  fn a_range_is_covered_by_the_segments_that_touch_it() {
    let segments = [(2, 9), (10, 10), (11, 30), (40, u32::MAX)];
    for (first, last, wanted) in [
      (2, 30, vec![2, 10, 11]),
      (5, 9, vec![2]),
      (9, 10, vec![2, 10]),
      (12, 12, vec![11]),
      (40, u32::MAX, vec![40]),
      (u32::MAX, u32::MAX, vec![40]),
    ] {
      let found = covered(&segments, first, last).unwrap();
      assert_eq!(found, wanted, "{first} to {last}");
    }
  }

  #[test]
  fn the_first_missing_ledger_is_named() {
    let segments = [(2, 9), (10, 10), (11, 30), (40, 50)];
    for (first, last, missing) in [
      (1, 9, 1),
      (2, 31, 31),
      (2, 50, 31),
      (35, 45, 35),
      (45, 51, 51),
      (60, 61, 60),
    ] {
      let error = covered(&segments, first, last).unwrap_err().to_string();
      let wanted = format!("the index has no ledger {missing}, asked for were {first} to {last}");
      assert_eq!(error, wanted);
    }
    assert!(covered(&[], 2, 3).is_err());
    assert!(covered(&segments, 9, 8).is_err());
  }

  #[test]
  fn a_ledger_in_two_segments_is_an_error() {
    let error = covered(&[(2, 9), (9, 20)], 3, 15).unwrap_err().to_string();
    assert_eq!(error, "the index has ledger 9 in two segments");
  }
}
