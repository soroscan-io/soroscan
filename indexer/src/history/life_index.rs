use std::path::Path;

use foldhash::HashMap;
use serde::Serialize;

use crate::error::Result;
use crate::history::blocks::Part;
use crate::history::lives::{LifeReader, StoredLives};
use crate::history::manifest::Manifest;
use crate::history::model::{LifeEvent, LifeKind, Subject};
use crate::history::rows::Position;

/// Finds what happened to one contract or code. The files hold it in the order
/// of the ledgers, so all of them are read once when they are opened.
pub struct LifeIndex {
  files: Vec<LifeReader>,
  // sorted, so those of a subject lie together in the order of the ledgers
  places: Vec<Place>,
}

/// A block that says something about a subject, and how much.
#[derive(Debug, Clone, Copy)]
struct Place {
  subject: Subject,
  file: usize,
  block: usize,
  counts: LifeCounts,
}

/// How often each thing happened to a subject.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct LifeCounts {
  pub uploaded: u32,
  pub created: u32,
  pub changed: u32,
  pub restored: u32,
  pub extended: u32,
}

impl LifeCounts {
  fn of(&self, kind: LifeKind) -> u32 {
    match kind {
      LifeKind::Uploaded => self.uploaded,
      LifeKind::Created => self.created,
      LifeKind::Changed => self.changed,
      LifeKind::Restored => self.restored,
      LifeKind::Extended => self.extended,
    }
  }

  fn add(&mut self, kind: LifeKind, more: u32) {
    let count = match kind {
      LifeKind::Uploaded => &mut self.uploaded,
      LifeKind::Created => &mut self.created,
      LifeKind::Changed => &mut self.changed,
      LifeKind::Restored => &mut self.restored,
      LifeKind::Extended => &mut self.extended,
    };
    *count = count.saturating_add(more);
  }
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
        let mut subjects: HashMap<Subject, LifeCounts> = HashMap::default();
        for event in reader.lives(block)?.iter().flat_map(|lives| &lives.events) {
          let counts = subjects.entry(event.subject()).or_default();
          counts.add(event.kind(), 1);
        }
        places.extend(subjects.into_iter().map(|(subject, counts)| Place {
          subject,
          file,
          block,
          counts,
        }));
      }
    }
    places.sort_unstable_by_key(|place| (place.subject, place.file, place.block));
    places.shrink_to_fit();
    Ok(Self { files, places })
  }

  /// How it came into being, for the first time.
  pub fn origin(&self, subject: &Subject) -> Result<Option<StoredLives>> {
    for place in self.places_of(subject) {
      let found = self.about(place, Position::END, LifeEvent::is_origin)?;
      if let Some(first) = found.into_iter().next() {
        return Ok(Some(first));
      }
    }
    Ok(None)
  }

  /// All that ever happened to it.
  pub fn counts(&self, subject: &Subject) -> LifeCounts {
    let mut counts = LifeCounts::default();
    for place in self.places_of(subject) {
      for kind in LifeKind::ALL {
        counts.add(kind, place.counts.of(kind));
      }
    }
    counts
  }

  /// Ends with the transaction that brings the number of events to `limit`.
  /// Has only events of one kind when `what` names it.
  pub fn page(
    &self,
    subject: &Subject,
    what: Option<LifeKind>,
    before: Position,
    limit: usize,
  ) -> Result<LifePage> {
    let mut page = LifePage {
      lives: Vec::new(),
      has_more: false,
    };
    let mut events = 0usize;
    let places = self.places_of(subject).iter().rev();
    for place in places.filter(|place| what.is_none_or(|what| place.counts.of(what) > 0)) {
      let is_wanted = |event: &LifeEvent| what.is_none_or(|what| event.kind() == what);
      for lives in self.about(place, before, is_wanted)?.into_iter().rev() {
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
    let from = self
      .places
      .partition_point(|place| place.subject < *subject);
    let to = self
      .places
      .partition_point(|place| place.subject <= *subject);
    self.places.get(from..to).unwrap_or_default()
  }

  // the wanted events of a block about its subject
  fn about(
    &self,
    place: &Place,
    end: Position,
    is_wanted: impl Fn(&LifeEvent) -> bool,
  ) -> Result<Vec<StoredLives>> {
    let file = self.files.get(place.file);
    let Some(file) = file.filter(|file| file.start(place.block) < end) else {
      return Ok(Vec::new());
    };
    let mut found = file.lives(place.block)?;
    found.retain(|lives| lives.position < end);
    for lives in &mut found {
      lives
        .events
        .retain(|event| event.subject() == place.subject && is_wanted(event));
    }
    found.retain(|lives| !lives.events.is_empty());
    Ok(found)
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::groups::merge_all;
  use crate::history::ledger::LedgerFacts;
  use crate::history::model::{Address, Listing};
  use crate::history::sample::{
    FIRST_LEDGER, ledgers, parts, reopened, some_ledgers, store, transaction_of,
  };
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

  fn is_a(event: &LifeEvent, kind: LifeKind) -> bool {
    match kind {
      LifeKind::Uploaded => matches!(event, LifeEvent::Uploaded { .. }),
      LifeKind::Created => matches!(event, LifeEvent::Created { .. }),
      LifeKind::Changed => matches!(event, LifeEvent::Changed { .. }),
      LifeKind::Restored => matches!(event, LifeEvent::Restored { .. }),
      LifeKind::Extended => matches!(event, LifeEvent::Extended { .. }),
    }
  }

  fn only(lives: &[StoredLives], what: LifeKind) -> Vec<StoredLives> {
    let mut lives = lives.to_vec();
    for lives in &mut lives {
      lives.events.retain(|event| is_a(event, what));
    }
    lives.retain(|lives| !lives.events.is_empty());
    lives
  }

  fn counted(lives: &[StoredLives]) -> LifeCounts {
    let count = |kind| u32::try_from(only(lives, kind).len()).unwrap();
    LifeCounts {
      uploaded: count(LifeKind::Uploaded),
      created: count(LifeKind::Created),
      changed: count(LifeKind::Changed),
      restored: count(LifeKind::Restored),
      extended: count(LifeKind::Extended),
    }
  }

  fn starts_with_origin(lives: &StoredLives) -> bool {
    let first = lives.events.first();
    matches!(
      first,
      Some(LifeEvent::Uploaded { .. } | LifeEvent::Created { .. })
    )
  }

  fn walk(
    index: &LifeIndex,
    subject: &Subject,
    what: Option<LifeKind>,
    limit: usize,
  ) -> Vec<StoredLives> {
    let mut found: Vec<StoredLives> = Vec::new();
    loop {
      let before = found.last().map_or(Position::END, |last| last.position);
      let page = index.page(subject, what, before, limit).unwrap();
      let events: Vec<usize> = page.lives.iter().map(|lives| lives.events.len()).collect();
      let without_last: usize = events.iter().rev().skip(1).sum();
      assert!(events.is_empty() || without_last < limit);
      assert!(events.iter().sum::<usize>() >= limit || !page.has_more);
      if what.is_some() {
        assert!(events.iter().all(|events| *events == 1));
        assert!(events.len() == limit || !page.has_more);
      }
      assert!(found.is_empty() || !events.is_empty(), "nothing was left");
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
      let all = wanted(ledgers, &subject);
      let origin = all.iter().find(|lives| starts_with_origin(lives)).cloned();
      let origin = origin.map(|mut lives| {
        lives.events.truncate(1);
        lives
      });
      assert_eq!(index.origin(&subject).unwrap(), origin);
      assert_eq!(index.counts(&subject), counted(&all));

      let kinds = LifeKind::ALL.map(|kind| (Some(kind), only(&all, kind)));
      for (what, mut wanted) in kinds.into_iter().chain([(None, all)]) {
        wanted.reverse();
        assert_eq!(walk(index, &subject, what, limit), wanted);
        if !wanted.is_empty() {
          let place = from(wanted.len());
          let page = index.page(&subject, what, wanted[place].position, usize::MAX);
          assert_eq!(page.unwrap().lives, wanted[place + 1..]);
        }
      }
    }
  }

  // anybody can look for an id that begins like another one
  #[test]
  fn ids_that_begin_alike_are_counted_apart() {
    let mut other = [1; 32];
    other[31] = 2;
    let extended = |subject| LifeEvent::Extended { subject, until: 9 };
    let mut transaction = transaction_of(Address::Account([0; 32]), Listing::Always);
    transaction.lives = [[1; 32], other].map(Subject::Contract).map(extended).into();
    let mut ledgers = some_ledgers();
    ledgers.truncate(1);
    ledgers[0].transactions = vec![transaction.clone(), transaction];
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let index = opened(&folder);
    let twice = LifeCounts {
      extended: 2,
      ..LifeCounts::default()
    };
    for id in [[1; 32], other] {
      assert_eq!(index.counts(&Subject::Contract(id)), twice);
      assert_eq!(index.counts(&Subject::Code(id)), LifeCounts::default());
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
