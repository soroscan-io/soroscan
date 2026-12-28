use std::path::Path;

use crate::error::Result;
use crate::history::blocks::Part;
use crate::history::lives::{LifeReader, StoredLives};
use crate::history::manifest::Manifest;
use crate::history::model::Subject;
use crate::history::rows::Position;

/// Finds what happened to one contract or code. The files hold it in the order
/// of the ledgers, so all of them are read once when they are opened.
pub struct LifeIndex {
  files: Vec<LifeReader>,
  // sorted, so those of a subject lie together in the order of the ledgers
  places: Vec<Place>,
}

/// A block that says something about a subject.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Place {
  // the start of its id is enough, because the block has the whole one
  subject: u64,
  file: usize,
  block: usize,
}

/// Transactions that did something to a subject, the newest first, and of each
/// only what is about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LifePage {
  pub lives: Vec<StoredLives>,
  pub has_more: bool,
}

impl LifeIndex {
  pub fn open(folder: &Path, manifest: &Manifest) -> Result<Self> {
    let segments = manifest.segments.iter();
    let segments = segments.filter(|segment| segment.has(Part::Lives));
    let files = segments.map(|segment| segment.open(folder, LifeReader::open));
    let files: Vec<LifeReader> = files.collect::<Result<_>>()?;
    let mut places = Vec::new();
    for (file, reader) in files.iter().enumerate() {
      for block in 0..reader.blocks() {
        let lives = reader.lives(block)?;
        let events = lives.iter().flat_map(|lives| &lives.events);
        let subjects = events.map(|event| start_of(&event.subject()));
        let mut subjects: Vec<u64> = subjects.collect();
        subjects.sort_unstable();
        subjects.dedup();
        places.extend(subjects.into_iter().map(|subject| Place {
          subject,
          file,
          block,
        }));
      }
    }
    places.sort_unstable();
    places.shrink_to_fit();
    Ok(Self { files, places })
  }

  /// How it came into being, for the first time.
  pub fn origin(&self, subject: &Subject) -> Result<Option<StoredLives>> {
    for place in self.places_of(subject) {
      for mut lives in self.about(subject, place, Position::END)? {
        lives.events.retain(|event| event.is_origin());
        if !lives.events.is_empty() {
          return Ok(Some(lives));
        }
      }
    }
    Ok(None)
  }

  /// Ends with the transaction that brings the number of events to `limit`.
  pub fn page(&self, subject: &Subject, before: Position, limit: usize) -> Result<LifePage> {
    let mut page = LifePage {
      lives: Vec::new(),
      has_more: false,
    };
    let mut events = 0usize;
    for place in self.places_of(subject).iter().rev() {
      for lives in self.about(subject, place, before)?.into_iter().rev() {
        if events >= limit {
          page.has_more = true;
          return Ok(page);
        }
        events = events.saturating_add(lives.events.len());
        page.lives.push(lives);
      }
    }
    Ok(page)
  }

  fn places_of(&self, subject: &Subject) -> &[Place] {
    let start = start_of(subject);
    let from = self.places.partition_point(|place| place.subject < start);
    let to = self.places.partition_point(|place| place.subject <= start);
    self.places.get(from..to).unwrap_or_default()
  }

  fn about(&self, subject: &Subject, place: &Place, end: Position) -> Result<Vec<StoredLives>> {
    let file = self.files.get(place.file);
    let Some(file) = file.filter(|file| file.start(place.block) < end) else {
      return Ok(Vec::new());
    };
    let mut found = file.lives(place.block)?;
    found.retain(|lives| lives.position < end);
    for lives in &mut found {
      lives.events.retain(|event| event.subject() == *subject);
    }
    found.retain(|lives| !lives.events.is_empty());
    Ok(found)
  }
}

fn start_of(subject: &Subject) -> u64 {
  let (Subject::Contract(id) | Subject::Code(id)) = subject;
  u64::from_be_bytes(id.first_chunk().copied().unwrap_or_default())
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::groups::merge_all;
  use crate::history::ledger::LedgerFacts;
  use crate::history::model::LifeEvent;
  use crate::history::sample::{FIRST_LEDGER, ledgers, parts, reopened, some_ledgers, store};
  use proptest::prelude::*;

  fn opened(folder: &Folder) -> LifeIndex {
    let manifest = Manifest::existing(folder.path()).unwrap();
    LifeIndex::open(folder.path(), &manifest).unwrap()
  }

  // the last one is in no ledger
  fn subjects() -> Vec<Subject> {
    let ids = (0..11).map(|number| [number; 32]);
    ids
      .flat_map(|id| [Subject::Contract(id), Subject::Code(id)])
      .collect()
  }

  fn is_about(event: &LifeEvent, wanted: &Subject) -> bool {
    match event {
      LifeEvent::Uploaded { code, .. } => *wanted == Subject::Code(*code),
      LifeEvent::Created { contract, .. } | LifeEvent::Changed { contract, .. } => {
        *wanted == Subject::Contract(*contract)
      }
      LifeEvent::Restored { subject, .. } | LifeEvent::Extended { subject, .. } => {
        subject == wanted
      }
    }
  }

  // the simplest way to find them, the oldest first
  fn wanted(ledgers: &[LedgerFacts], subject: &Subject) -> Vec<StoredLives> {
    let mut found = Vec::new();
    for ledger in ledgers {
      for (place, transaction) in (0..).zip(&ledger.transactions) {
        let ledger = ledger.sequence;
        let mut transaction = transaction.clone();
        transaction.lives.retain(|event| is_about(event, subject));
        found.extend(StoredLives::of(Position { ledger, place }, &transaction));
      }
    }
    found
  }

  fn starts_with_origin(lives: &StoredLives) -> bool {
    let first = lives.events.first();
    matches!(
      first,
      Some(LifeEvent::Uploaded { .. } | LifeEvent::Created { .. })
    )
  }

  fn walk(index: &LifeIndex, subject: &Subject, limit: usize) -> Vec<StoredLives> {
    let mut found: Vec<StoredLives> = Vec::new();
    loop {
      let before = found.last().map_or(Position::END, |last| last.position);
      let page = index.page(subject, before, limit).unwrap();
      let events: Vec<usize> = page.lives.iter().map(|lives| lives.events.len()).collect();
      let without_last: usize = events.iter().rev().skip(1).sum();
      assert!(events.is_empty() || without_last < limit);
      assert!(events.iter().sum::<usize>() >= limit || !page.has_more);
      found.extend(page.lives);
      if !page.has_more {
        return found;
      }
    }
  }

  // `from` chooses one of so many places to begin at
  fn check(
    index: &LifeIndex,
    ledgers: &[LedgerFacts],
    limit: usize,
    from: impl Fn(usize) -> usize,
  ) {
    for subject in subjects() {
      let mut wanted = wanted(ledgers, &subject);
      let origin = wanted
        .iter()
        .find(|lives| starts_with_origin(lives))
        .cloned();
      let origin = origin.map(|mut lives| {
        lives.events.truncate(1);
        lives
      });
      assert_eq!(index.origin(&subject).unwrap(), origin);

      wanted.reverse();
      assert_eq!(walk(index, &subject, limit), wanted);
      if !wanted.is_empty() {
        let place = from(wanted.len());
        let page = index.page(&subject, wanted[place].position, usize::MAX);
        assert_eq!(page.unwrap().lives, wanted[place + 1..]);
      }
    }
  }

  #[test]
  fn a_life_can_go_over_many_blocks() {
    let once = some_ledgers();
    let again = once.iter().cycle().take(once.len() * 12);
    let ledgers = (0..).zip(again).map(|(number, ledger)| LedgerFacts {
      sequence: FIRST_LEDGER + number,
      ..ledger.clone()
    });
    let ledgers: Vec<LedgerFacts> = ledgers.collect();
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let index = opened(&folder);
    assert!(index.files[0].blocks() > 5);
    check(&index, &ledgers, 7, |count| count / 2);
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(16))]
    #[test]
    fn every_life_is_found_whole_and_in_order(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..5),
      merge in any::<bool>(),
      limit in 1usize..9,
      from in any::<prop::sample::Index>(),
    ) {
      let folder = Folder::create();
      store(folder.path(), &parts(&ledgers, &cuts), false);
      if merge {
        merge_all(reopened(folder.path()), 500).unwrap();
      }
      check(&opened(&folder), &ledgers, limit, |count| from.index(count));
    }
  }
}
