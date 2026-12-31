use std::ops::Range;
use std::path::Path;

use crate::error::{Error, Result};
use crate::history::coverage::covering;
use crate::history::figures::FiguresReader;
use crate::history::manifest::Manifest;

/// When the ledgers of an index closed. It opens nothing else of the index, so
/// it takes far less memory than an `Index`.
pub struct Times {
  segments: Vec<Part>,
  first_ledger: u32,
  last_ledger: u32,
}

struct Part {
  first_ledger: u32,
  last_ledger: u32,
  figures: FiguresReader,
}

impl Times {
  pub fn open(folder: &Path) -> Result<Self> {
    let manifest = Manifest::existing(folder)?;
    let segments = manifest.segments.as_slice();
    let (Some(first), Some(last)) = (segments.first(), segments.last()) else {
      let reason = format!("the index in {} has no ledger", folder.display());
      return Err(Error::Usage(reason));
    };
    let (first_ledger, last_ledger) = (first.first_ledger, last.last_ledger);
    let segments = covering(&manifest, first_ledger, last_ledger)?.iter();
    let segments = segments.map(|segment| {
      Ok(Part {
        first_ledger: segment.first_ledger,
        last_ledger: segment.last_ledger,
        figures: segment.open(folder, FiguresReader::open)?,
      })
    });
    Ok(Self {
      segments: segments.collect::<Result<_>>()?,
      first_ledger,
      last_ledger,
    })
  }

  pub fn first_ledger(&self) -> u32 {
    self.first_ledger
  }

  /// When the last ledger closed, in seconds since 1970.
  pub fn end(&self) -> Result<u64> {
    let last = self.last_ledger..self.last_ledger.saturating_add(1);
    let nothing = || Error::Unexpected("the last ledger has no time".to_owned());
    self.closed(&last)?.last().copied().ok_or_else(nothing)
  }

  /// The first ledger that closed at this moment or later, and the one after the
  /// last when none did.
  pub fn first_since(&self, time: u64) -> Result<u32> {
    let segments = self.segments.iter();
    let started = segments.take_while(|segment| segment.figures.starts_before(time));
    let Some(segment) = started.last() else {
      return Ok(self.first_ledger);
    };
    let before = segment.figures.closed_before(time)?;
    Ok(segment.first_ledger.saturating_add(before))
  }

  /// When each of these ledgers closed. They must be in the index.
  pub fn closed(&self, ledgers: &Range<u32>) -> Result<Vec<u64>> {
    let mut times = Vec::with_capacity(ledgers.len());
    for segment in &self.segments {
      let end = segment.last_ledger.saturating_add(1).min(ledgers.end);
      let inside = segment.first_ledger.max(ledgers.start)..end;
      if !inside.is_empty() {
        let place = |ledger: u32| ledger.saturating_sub(segment.first_ledger);
        times.extend(
          segment
            .figures
            .close_times(place(inside.start)..place(inside.end))?,
        );
      }
    }
    Ok(times)
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::sample::{ledgers, parts, store};
  use proptest::prelude::*;

  #[test]
  fn an_index_without_a_ledger_has_no_times() {
    let folder = Folder::create();
    assert!(Times::open(folder.path()).is_err());
    Manifest::new(false).save(folder.path()).unwrap();
    assert!(Times::open(folder.path()).is_err());
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(24))]
    #[test]
    fn times_are_those_of_the_ledgers(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..4),
      ends in any::<[prop::sample::Index; 2]>(),
      offsets in prop::array::uniform2(0u64..3),
    ) {
      let folder = Folder::create();
      store(folder.path(), &parts(&ledgers, &cuts), false);
      let times = Times::open(folder.path()).unwrap();
      let last = &ledgers[ledgers.len() - 1];
      prop_assert_eq!(times.end().unwrap(), last.close_time);
      prop_assert_eq!(times.first_ledger(), ledgers[0].sequence);

      let mut ends = ends.map(|end| ledgers[end.index(ledgers.len())].close_time);
      ends.sort_unstable();
      let [from, until] = [ends[0] + offsets[0] - 1, ends[1] + offsets[1]];
      let inside = |time: &u64| (from..until).contains(time);
      let wanted: Vec<_> = ledgers.iter().filter(|ledger| inside(&ledger.close_time)).collect();
      let found = times.first_since(from).unwrap()..times.first_since(until).unwrap();
      let sequences: Vec<u32> = wanted.iter().map(|ledger| ledger.sequence).collect();
      prop_assert_eq!(Vec::from_iter(found.clone()), sequences);
      let closed: Vec<u64> = wanted.iter().map(|ledger| ledger.close_time).collect();
      prop_assert_eq!(times.closed(&found).unwrap(), closed);
    }
  }
}
