use std::iter::Peekable;
use std::path::Path;

use foldhash::HashMap;

use crate::error::{Error, Result};
use crate::history::arguments::{ArgumentReader, CallKey};
use crate::history::blocks::Part;
use crate::history::days::{DaysReader, FlowDay, Line, PairDay, TokenDay};
use crate::history::facts::Standing;
use crate::history::figures::FiguresReader;
use crate::history::flows::Flow;
use crate::history::hashes::HashReader;
use crate::history::lists::{Entry, ListReader, Mention};
use crate::history::lives::LifeReader;
use crate::history::manifest::Segment;
use crate::history::rows::{Other, RowReader, StoredRow};
use crate::history::stream::Items;
use crate::history::sums::{NetworkSums, PairSums, TokenSums};

/// Reads a merged segment from its files and fails unless it says exactly what
/// its sources say together. Tells how many different addresses, tokens and
/// functions it uses.
pub fn compare(index: &Path, merged: &Segment, sources: &[Segment]) -> Result<[u64; 3]> {
  let mut comparison = Comparison {
    index,
    merged,
    sources,
    first_rows: Vec::new(),
    standing: Standing::default(),
    used: Used::default(),
  };
  comparison.figures()?;
  comparison.hashes()?;
  comparison.rows()?;
  for part in [Part::Accounts, Part::Contracts, Part::Tokens] {
    comparison.list(part)?;
  }
  if comparison.standing != Standing::default() {
    return Err(comparison.differs("accounts, contracts or tokens"));
  }
  comparison.arguments()?;
  comparison.days()?;
  if merged.has(Part::Lives) {
    comparison.lives()?;
  }
  let Used {
    addresses,
    tokens,
    functions,
  } = comparison.used;
  Ok([addresses.count(), tokens.count(), functions.count()])
}

struct Comparison<'a> {
  index: &'a Path,
  merged: &'a Segment,
  sources: &'a [Segment],
  // number of the first row of each source, counted while rows are compared
  first_rows: Vec<u32>,
  standing: Standing,
  used: Used,
}

/// What is left of each source. An item of the merged segment takes the next
/// one of its source away, and at the end nothing may be left.
struct Left<I>(Vec<I>);

impl<T, I: Iterator<Item = Result<T>>> Left<I> {
  fn next(&mut self, source: usize) -> Result<Option<T>> {
    self.0.get_mut(source).and_then(Iterator::next).transpose()
  }

  fn ends(mut self) -> Result<bool> {
    for items in &mut self.0 {
      if items.next().transpose()?.is_some() {
        return Ok(false);
      }
    }
    Ok(true)
  }
}

impl<T, I: Iterator<Item = Result<T>>> Left<Peekable<I>> {
  fn next_if(&mut self, source: usize, wanted: impl Fn(&T) -> bool) -> Result<Option<T>> {
    let items = self.0.get_mut(source);
    // an error is taken in any case
    let taken = |item: &Result<T>| item.as_ref().map_or(true, &wanted);
    items.and_then(|items| items.next_if(taken)).transpose()
  }
}

impl Comparison<'_> {
  fn differs(&self, part: &str) -> Error {
    Error::Damaged {
      path: self.merged.folder(self.index).join(part),
      reason: "does not say what its sources say".to_owned(),
    }
  }

  fn equal(&self, part: Part, equal: bool) -> Result<()> {
    if equal {
      return Ok(());
    }
    Err(self.differs(part.name()))
  }

  fn open<R>(&self, open: impl Fn(&Path, u32) -> Result<R>) -> Result<Vec<R>> {
    let sources = self.sources.iter();
    sources
      .map(|source| source.open(self.index, &open))
      .collect()
  }

  // place and start of the last source that starts at a ledger or before it
  fn source_of_ledger(&self, ledger: u32) -> Option<(usize, u32)> {
    let sources = self.sources;
    let after = sources.partition_point(|source| source.first_ledger <= ledger);
    let place = after.checked_sub(1)?;
    Some((place, sources.get(place)?.first_ledger))
  }

  // the same for a row; a source without rows is never the last one
  fn source_of_row(&self, row: u32) -> Option<(usize, u32)> {
    let after = self.first_rows.partition_point(|first| *first <= row);
    let place = after.checked_sub(1)?;
    Some((place, *self.first_rows.get(place)?))
  }

  fn figures(&self) -> Result<()> {
    let reader = self.merged.open(self.index, FiguresReader::open)?;
    let mut merged = reader.into_stream();
    let mut ledger = self.merged.first_ledger;
    for source in self.sources {
      for figures in source.open(self.index, FiguresReader::open)?.into_stream() {
        let found = merged.next().transpose()?;
        self.equal(Part::Ledgers, found == Some(figures?))?;
        ledger = ledger.saturating_add(1);
      }
      // the count is behind when there is a gap before this source
      let is_whole = ledger == source.last_ledger.saturating_add(1);
      self.equal(Part::Ledgers, is_whole)?;
    }
    self.equal(Part::Ledgers, merged.next().is_none())
  }

  fn hashes(&self) -> Result<()> {
    let reader = self.merged.open(self.index, HashReader::open)?;
    let readers = self.open(HashReader::open)?;
    let mut left = Left(readers.iter().map(HashReader::stream).collect());
    let mut finder = reader.finder();
    for entry in reader.stream() {
      let entry = entry?;
      let ledger = self.merged.first_ledger.saturating_add(entry.ledger());
      let source = self.source_of_ledger(ledger);
      let (source, first_ledger) = source.ok_or_else(|| self.differs(Part::Hashes.name()))?;
      let own = entry.with_ledger(ledger.saturating_sub(first_ledger));
      let is_there = left.next(source)? == Some(own) && finder.finds(entry)?;
      self.equal(Part::Hashes, is_there)?;
    }
    self.equal(Part::Hashes, left.ends()?)
  }

  fn rows(&mut self) -> Result<()> {
    let reader = self.merged.open(self.index, RowReader::open)?;
    let mut standing = Standing::default();
    let mut used = Used::default();
    let mut merged = Items::new(reader.blocks(), |block| {
      let rows = reader.block(block)?;
      standing.add_rows(block, &rows);
      rows.iter().for_each(|row| used.add_row(row));
      Ok(rows)
    });
    let mut count = 0u32;
    for source in self.sources {
      self.first_rows.push(count);
      for row in source.open(self.index, RowReader::open)?.into_stream() {
        let found = merged.next().transpose()?;
        self.equal(Part::Rows, found == Some(row?))?;
        count = count.saturating_add(1);
      }
    }
    self.equal(Part::Rows, merged.next().is_none())?;
    drop(merged);
    self.standing = standing;
    self.used = used;
    Ok(())
  }

  fn list(&mut self, part: Part) -> Result<()> {
    let open = |folder: &Path, first| ListReader::open(folder, part, first);
    let reader = self.merged.open(self.index, open)?;
    let readers = self.open(open)?;
    let mut singles = Singles {
      left: Left(readers.iter().map(ListReader::stream).collect()),
      left_out: HashMap::default(),
    };
    let mut left_out: HashMap<u32, u64> = HashMap::default();
    let mut last: Option<Entry> = None;
    for mention in reader.stream() {
      let mention = mention?;
      let (entry, id) = (mention.entry, mention.entry.id());
      self.equal(part, last < Some(entry))?;
      if mention.left_out > 0 {
        // a reader looks for it at the start of a list only
        let is_first = last.is_none_or(|last| last.id() != id);
        self.equal(part, is_first)?;
        left_out.insert(id, mention.left_out.into());
      }
      last = Some(entry);
      self.used.add_mention(part, &mention);
      if !entry.is_single() {
        self.standing.remove(part, id, entry.number());
        continue;
      }
      let source = self.source_of_row(entry.number());
      let (source, first_row) = source.ok_or_else(|| self.differs(part.name()))?;
      let own = Entry::single(id, entry.number().saturating_sub(first_row));
      self.equal(part, singles.next(source)? == Some((own, mention.note)))?;
    }
    for source in 0..self.sources.len() {
      self.equal(part, singles.next(source)?.is_none())?;
    }
    self.equal(part, singles.left_out == left_out)
  }

  fn arguments(&self) -> Result<()> {
    let reader = self.merged.open(self.index, ArgumentReader::open)?;
    let readers = self.open(ArgumentReader::open)?;
    let mut left = Left(readers.iter().map(ArgumentReader::stream).collect());
    let mut last = None;
    for call in reader.stream() {
      let (key, call) = call?;
      let source = self.source_of_row(key.row);
      let (source, first_row) = source.ok_or_else(|| self.differs(Part::Arguments.name()))?;
      let row = key.row.saturating_sub(first_row);
      let own = CallKey { row, ..key };
      let is_there = left.next(source)? == Some((own, call));
      self.equal(Part::Arguments, is_there && last < Some(key))?;
      last = Some(key);
    }
    self.equal(Part::Arguments, left.ends()?)
  }

  fn lives(&self) -> Result<()> {
    let reader = self.merged.open(self.index, LifeReader::open)?;
    let mut merged = reader.stream();
    let sources = self.sources.iter();
    for source in sources.filter(|source| source.has(Part::Lives)) {
      for lives in source.open(self.index, LifeReader::open)?.stream() {
        let found = merged.next().transpose()?;
        self.equal(Part::Lives, found == Some(lives?))?;
      }
    }
    self.equal(Part::Lives, merged.next().is_none())
  }

  fn days(&mut self) -> Result<()> {
    let merged = self.merged.open(self.index, DaysReader::open)?;
    let readers = self.open(DaysReader::open)?;
    let mut with_day: HashMap<u32, Vec<usize>> = HashMap::default();
    for (source, reader) in readers.iter().enumerate() {
      for (day, _) in reader.network()? {
        with_day.entry(day).or_default().push(source);
      }
    }
    let days = Days {
      merged,
      readers,
      with_day,
    };
    let mut used = std::mem::take(&mut self.used);
    let equal = days.equal::<(u32, NetworkSums)>(|_| {})?
      && days.equal::<(TokenDay, TokenSums)>(|(key, _)| used.tokens.add(key.token))?
      && days.equal::<(FlowDay, Flow)>(|(key, _)| {
        used.addresses.add(key.address);
        used.tokens.add(key.token);
      })?
      // both tokens have sums of their own
      && days.equal::<(PairDay, PairSums)>(|_| {})?;
    self.used = used;
    self.equal(Part::Days, equal)
  }
}

/// The rows that the lists of the sources name. The blocks that they name are
/// left aside, because rows alone tell those of the merged segment.
struct Singles<I> {
  left: Left<I>,
  /// How many transactions of an id have no row, added up on the way.
  left_out: HashMap<u32, u64>,
}

impl<I: Iterator<Item = Result<Mention>>> Singles<I> {
  fn next(&mut self, source: usize) -> Result<Option<(Entry, Option<u32>)>> {
    while let Some(mention) = self.left.next(source)? {
      if mention.left_out > 0 {
        let count = self.left_out.entry(mention.entry.id()).or_default();
        *count = count.saturating_add(mention.left_out.into());
      }
      if mention.entry.is_single() {
        return Ok(Some((mention.entry, mention.note)));
      }
    }
    Ok(None)
  }
}

struct Days {
  merged: DaysReader,
  readers: Vec<DaysReader>,
  /// The sources that hold ledgers of a day.
  with_day: HashMap<u32, Vec<usize>>,
}

impl Days {
  // whether each line is the sum of what the sources say about its day
  fn equal<L: Line + PartialEq>(&self, mut use_ids: impl FnMut(&L)) -> Result<bool> {
    let lines = self.readers.iter().map(DaysReader::stream::<L>);
    let mut left = Left(lines.map(Iterator::peekable).collect());
    let mut last = None;
    for line in self.merged.stream::<L>() {
      let line = line?;
      let place = Some(line.place());
      let mut sum: Option<L> = None;
      for source in self.with_day.get(&line.day()).into_iter().flatten() {
        let own = left.next_if(*source, |own| Some(own.place()) == place)?;
        match (&mut sum, own) {
          (Some(sum), Some(own)) => sum.merge(&own),
          (None, own) => sum = own,
          (Some(_), None) => {}
        }
      }
      use_ids(&line);
      if last >= place || sum != Some(line) {
        return Ok(false);
      }
      last = place;
    }
    left.ends()
  }
}

/// The ids that a segment uses.
#[derive(Default)]
struct Used {
  addresses: Ids,
  tokens: Ids,
  functions: Ids,
}

impl Used {
  // the source, a called contract and the tokens stand in lists too
  fn add_row(&mut self, row: &StoredRow) {
    let other = match row.shape.other {
      Other::Pool(id) => Some(id),
      Other::Separate => row.other,
      Other::Contract(_) | Other::Nobody | Other::Source => None,
    };
    if let Some(id) = other {
      self.addresses.add(id);
    }
    if let Some(id) = row.shape.function {
      self.functions.add(id);
    }
  }

  fn add_mention(&mut self, part: Part, mention: &Mention) {
    let id = mention.entry.id();
    if part == Part::Tokens {
      self.tokens.add(id);
    } else {
      self.addresses.add(id);
    }
    if let (true, Some(note)) = (mention.entry.is_single(), mention.note) {
      self.functions.add(note >> 1);
    }
  }
}

/// A bit for each id.
#[derive(Default)]
struct Ids(Vec<u64>);

impl Ids {
  fn add(&mut self, id: u32) {
    let place = usize::try_from(id / u64::BITS).unwrap_or(usize::MAX);
    if place >= self.0.len() {
      self.0.resize(place.saturating_add(1), 0);
    }
    if let Some(bits) = self.0.get_mut(place) {
      *bits |= 1 << (id % u64::BITS);
    }
  }

  fn count(&self) -> u64 {
    let ones = self.0.iter().map(|bits| u64::from(bits.count_ones()));
    ones.fold(0, u64::saturating_add)
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::arguments::{ArgumentWriter, StoredCall};
  use crate::history::book::Book;
  use crate::history::check::tests::change;
  use crate::history::days::{DaysWriter, LINES_PER_BLOCK};
  use crate::history::figures::Figures;
  use crate::history::file::tests::Folder;
  use crate::history::hashes::HASHES_PER_BLOCK;
  use crate::history::ledger::LedgerFacts;
  use crate::history::lists::ENTRIES_PER_BLOCK;
  use crate::history::lives::StoredLives;
  use crate::history::lives::tests::{self as lives, MISTAKES, cut};
  use crate::history::manifest::Manifest;
  use crate::history::model::{Address, Amount, ContractUse, Kind, Listing, Side, Token};
  use crate::history::sample::{FIRST_LEDGER, some_ledgers, store, transaction_of, with_failures};
  use crate::history::sums::Sums;
  use crate::history::{figures, hashes, lists, merge, rows};
  use std::path::PathBuf;

  struct Written {
    folder: Folder,
    merged: Segment,
    sources: Vec<Segment>,
  }

  fn write(ledgers: &[LedgerFacts]) -> Written {
    let folder = Folder::create();
    let (first, others) = ledgers.split_at(ledgers.len() / 3);
    let (second, third) = others.split_at(others.len() / 2);
    store(folder.path(), &[first, second, third], false);
    let sources = Manifest::existing(folder.path()).unwrap().segments;
    let merged = Segment::joined(&sources).unwrap();
    let files = merged.folder(folder.path());
    std::fs::create_dir(&files).unwrap();
    merge::write(folder.path(), &sources, &files).unwrap();
    Written {
      folder,
      merged,
      sources,
    }
  }

  impl Written {
    fn compare(&self) -> Result<[u64; 3]> {
      compare(self.folder.path(), &self.merged, &self.sources)
    }

    fn path(&self, part: Part) -> PathBuf {
      self.merged.folder(self.folder.path()).join(part.name())
    }
  }

  #[test]
  fn a_part_that_says_something_else_is_noticed() {
    let ledgers = with_failures(some_ledgers());
    let right = write(&ledgers);
    right.compare().unwrap();
    for part in Part::ALL {
      let mut changed = ledgers.clone();
      change(part, &mut changed);
      let wrong = write(&changed);
      wrong.compare().unwrap();

      let bytes = std::fs::read(right.path(part)).unwrap();
      let others = std::fs::read(wrong.path(part)).unwrap();
      assert_ne!(others, bytes, "{}", part.name());
      std::fs::write(right.path(part), others).unwrap();
      let error = right.compare().expect_err(part.name());
      assert!(!error.to_string().contains("damage"), "{error}");
      std::fs::write(right.path(part), bytes).unwrap();
    }
    right.compare().unwrap();
  }

  type Damage = fn(&mut Vec<Mention>);

  #[test]
  fn a_list_that_says_something_else_is_noticed() {
    let written = write(&with_failures(some_ledgers()));
    let folder = written.merged.folder(written.folder.path());
    let first = written.merged.first_ledger;
    let rows = RowReader::open(&folder, first).unwrap().rows();
    let rows = u32::try_from(rows).unwrap();
    let damages: [(Part, Damage); 5] = [
      // in the order of its file blocks, but not in that of the list
      (Part::Accounts, |mentions| {
        let (one, other) = mentions.split_at_mut(ENTRIES_PER_BLOCK);
        let is_block = |mention: &&mut Mention| !mention.entry.is_single() && mention.left_out == 0;
        let first = one.iter_mut().find(is_block).unwrap();
        std::mem::swap(first, other.iter_mut().rfind(is_block).unwrap());
        for mentions in [one, other] {
          mentions.sort_unstable_by_key(|mention| mention.entry);
        }
      }),
      (Part::Accounts, |mentions| {
        let known = mentions.iter_mut().find(|mention| mention.left_out > 0);
        known.unwrap().left_out += 1;
      }),
      (Part::Accounts, |mentions| {
        let single = mentions
          .iter()
          .rposition(|mention| mention.entry.is_single());
        mentions.remove(single.unwrap());
      }),
      (Part::Tokens, |mentions| {
        let block = mentions
          .iter()
          .rposition(|mention| !mention.entry.is_single());
        mentions.remove(block.unwrap());
      }),
      (Part::Contracts, |mentions| {
        let single = mentions
          .iter_mut()
          .find(|mention| mention.entry.is_single());
        single
          .unwrap()
          .note
          .as_mut()
          .map(|note| *note ^= 1)
          .unwrap();
      }),
    ];
    for (part, damage) in damages {
      let reader = ListReader::open(&folder, part, first).unwrap();
      let mut mentions = reader.stream().collect::<Result<Vec<_>>>().unwrap();
      let bytes = std::fs::read(written.path(part)).unwrap();
      let write = |mentions: &[Mention]| {
        lists::write(&folder, part, first, rows, || {
          mentions.iter().copied().map(Ok)
        })
        .unwrap();
        written.compare()
      };
      write(&mentions).unwrap();
      damage(&mut mentions);
      assert!(write(&mentions).is_err(), "{}", part.name());
      std::fs::write(written.path(part), bytes).unwrap();
    }
  }

  type DamagedCalls = fn(&mut [StoredCall; 2]);

  #[test]
  fn a_call_that_says_something_else_is_noticed() {
    let written = write(&some_ledgers());
    let folder = written.merged.folder(written.folder.path());
    let first = written.merged.first_ledger;
    let reader = ArgumentReader::open(&folder, first).unwrap();
    let (keys, calls): (Vec<_>, Vec<_>) = reader.stream().map(Result::unwrap).unzip();
    let damages: [DamagedCalls; 7] = [
      |_| {},
      |[call, _]| call.hash[31] ^= 1,
      |[call, _]| call.fee ^= 1,
      |[call, other]| call.arguments = other.arguments.clone(),
      |[call, other]| std::mem::swap(&mut call.hash, &mut other.hash),
      |[call, other]| std::mem::swap(&mut call.fee, &mut other.fee),
      |[call, other]| std::mem::swap(call, other),
    ];
    for (number, damage) in damages.into_iter().enumerate() {
      let mut calls = calls.clone();
      damage(calls[7..].first_chunk_mut().unwrap());
      let mut writer = ArgumentWriter::create(&folder, first).unwrap();
      for (key, call) in keys.iter().zip(&calls) {
        writer.push(*key, call).unwrap();
      }
      writer.finish().unwrap();
      assert_eq!(written.compare().is_err(), number > 0, "{number}");
    }
  }

  #[test]
  fn a_mistake_about_a_life_is_noticed() {
    let written = write(&some_ledgers());
    let folder = written.merged.folder(written.folder.path());
    let first = written.merged.first_ledger;
    let reader = LifeReader::open(&folder, first).unwrap();
    let right: Vec<_> = reader.stream().map(Result::unwrap).collect();
    let write_again = |said: &[StoredLives]| {
      lives::write(&folder, first, said);
      written.compare()
    };
    for (name, mistake) in MISTAKES {
      let mut said = right.clone();
      mistake(&mut said);
      assert!(write_again(&said).is_err(), "{name}");
    }
    write_again(&right).unwrap();
    cut(&folder.join("lives"));
    assert!(written.compare().is_err());
  }

  fn copy<L: Line>(reader: &DaysReader, lost: usize, out: &mut DaysWriter) {
    let lines = reader.stream::<L>().count() - lost;
    let first_day = reader.first_day::<L>().unwrap();
    let copied = out.section(first_day, || reader.stream::<L>().take(lines));
    copied.unwrap();
  }

  #[test]
  fn a_part_that_lost_its_end_is_noticed() {
    let written = write(&some_ledgers());
    let folder = written.merged.folder(written.folder.path());
    let first = written.merged.first_ledger;
    let ledgers = written.merged.last_ledger - first + 1;

    let reader = HashReader::open(&folder, first).unwrap();
    for lost in [1, 0] {
      let count = reader.hashes() - lost;
      let entries = reader.stream().take(count.try_into().unwrap());
      hashes::write(&folder, first, ledgers, count, entries).unwrap();
      assert_eq!(written.compare().is_err(), lost > 0);
    }

    let reader = ArgumentReader::open(&folder, first).unwrap();
    for lost in [1, 0] {
      let calls = reader.stream().count() - lost;
      let mut writer = ArgumentWriter::create(&folder, first).unwrap();
      for call in reader.stream().take(calls) {
        let (key, call) = call.unwrap();
        writer.push(key, &call).unwrap();
      }
      writer.finish().unwrap();
      assert_eq!(written.compare().is_err(), lost > 0);
    }

    let reader = DaysReader::open(&folder, first).unwrap();
    for lost in [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
      [0; 4],
    ] {
      let mut out = DaysWriter::create(&folder, first).unwrap();
      copy::<(u32, NetworkSums)>(&reader, lost[0], &mut out);
      copy::<(TokenDay, TokenSums)>(&reader, lost[1], &mut out);
      copy::<(FlowDay, Flow)>(&reader, lost[2], &mut out);
      copy::<(PairDay, PairSums)>(&reader, lost[3], &mut out);
      out.finish().unwrap();
      assert_eq!(written.compare().is_err(), lost != [0; 4], "{lost:?}");
    }
  }

  #[test]
  fn a_part_that_goes_on_is_noticed() {
    let written = write(&some_ledgers());
    let folder = written.merged.folder(written.folder.path());
    let first = written.merged.first_ledger;

    let reader = FiguresReader::open(&folder, first).unwrap();
    let ledgers = reader.all().unwrap();
    for more in [1, 0] {
      let ledgers = || {
        let more = std::iter::repeat_n(Figures::default(), more);
        ledgers.iter().copied().chain(more).map(Ok)
      };
      figures::write(&folder, first, ledgers).unwrap();
      assert_eq!(written.compare().is_err(), more > 0);
    }

    let reader = RowReader::open(&folder, first).unwrap();
    let bounds = reader.bounds();
    let known: Vec<_> = reader.into_stream().map(Result::unwrap).collect();
    let mut next = known.last().unwrap().clone();
    next.position.place += 1;
    for more in [1, 0] {
      let rows = || {
        let more = std::iter::repeat_n(next.clone(), more);
        known.iter().cloned().chain(more).map(Ok)
      };
      rows::write(&folder, first, bounds, rows).unwrap();
      assert_eq!(written.compare().is_err(), more > 0);
    }
  }

  // enough for several blocks of each part, and every ledger has its own day
  // and hashes
  fn write_many() -> Written {
    let mut ledgers: Vec<_> = some_ledgers().into_iter().cycle().take(60).collect();
    for (number, ledger) in (0..).zip(&mut ledgers) {
      ledger.sequence = FIRST_LEDGER + number;
      ledger.close_time = u64::from(number) * 86_400;
      let hashes = ledger
        .transactions
        .iter_mut()
        .flat_map(|transaction| [Some(&mut transaction.hash), transaction.inner_hash.as_mut()]);
      for hash in hashes.flatten() {
        hash[0] ^= u8::try_from(number).unwrap();
      }
    }
    let mut transactions = ledgers
      .iter_mut()
      .flat_map(|ledger| &mut ledger.transactions);
    let large = transactions.rfind(|transaction| transaction.arguments.is_some());
    large.unwrap().arguments = Some(vec![0; 1 << 16]);
    write(&ledgers)
  }

  // Moves an item behind the end of a block. Every source still finds its own
  // items in order, and each block is sorted, but not the whole.
  fn misplace<T>(written: &Written, items: &mut [T], end: usize, ledger: impl Fn(&T) -> u32) {
    let source = |item| {
      let ledger = ledger(item);
      let sources = &written.sources;
      sources.partition_point(|source| source.first_ledger <= ledger)
    };
    let behind = source(&items[end]);
    let before = items[..end].iter().rposition(|item| source(item) != behind);
    items[before.unwrap()..=end].rotate_left(1);
  }

  #[test]
  fn a_hash_in_the_wrong_place_is_noticed() {
    let written = write_many();
    let folder = written.merged.folder(written.folder.path());
    let reader = HashReader::open(&folder, FIRST_LEDGER).unwrap();
    let mut entries: Vec<_> = reader.stream().map(Result::unwrap).collect();
    for is_wrong in [false, true] {
      if is_wrong {
        misplace(&written, &mut entries, HASHES_PER_BLOCK, |entry| {
          FIRST_LEDGER + entry.ledger()
        });
      }
      let entries = entries.iter().copied().map(Ok);
      hashes::write(&folder, FIRST_LEDGER, 60, reader.hashes(), entries).unwrap();
      assert_eq!(written.compare().is_err(), is_wrong);
    }
  }

  #[test]
  fn a_call_in_the_wrong_place_is_noticed() {
    let written = write_many();
    let folder = written.merged.folder(written.folder.path());
    let rows = RowReader::open(&folder, FIRST_LEDGER).unwrap();
    let rows: Vec<_> = rows.into_stream().map(Result::unwrap).collect();
    let reader = ArgumentReader::open(&folder, FIRST_LEDGER).unwrap();
    let mut calls: Vec<_> = reader.stream().map(Result::unwrap).collect();
    // a block ends with it wherever it stands
    let largest = (0..calls.len()).max_by_key(|place| calls[*place].1.arguments.len());
    for is_wrong in [false, true] {
      if is_wrong {
        misplace(&written, &mut calls, largest.unwrap(), |(key, _)| {
          rows[usize::try_from(key.row).unwrap()].position.ledger
        });
      }
      let mut writer = ArgumentWriter::create(&folder, FIRST_LEDGER).unwrap();
      for (key, call) in &calls {
        writer.push(*key, call).unwrap();
      }
      writer.finish().unwrap();
      assert_eq!(written.compare().is_err(), is_wrong);
    }
  }

  #[test]
  fn a_sum_in_the_wrong_place_is_noticed() {
    let written = write_many();
    let folder = written.merged.folder(written.folder.path());
    let reader = DaysReader::open(&folder, FIRST_LEDGER).unwrap();
    let mut flows: Vec<(FlowDay, Flow)> = reader.stream().map(Result::unwrap).collect();
    for is_wrong in [false, true] {
      if is_wrong {
        misplace(&written, &mut flows, LINES_PER_BLOCK, |(key, _)| {
          FIRST_LEDGER + key.day
        });
      }
      let mut out = DaysWriter::create(&folder, FIRST_LEDGER).unwrap();
      copy::<(u32, NetworkSums)>(&reader, 0, &mut out);
      copy::<(TokenDay, TokenSums)>(&reader, 0, &mut out);
      out.section(0, || flows.iter().cloned().map(Ok)).unwrap();
      copy::<(PairDay, PairSums)>(&reader, 0, &mut out);
      out.finish().unwrap();
      assert_eq!(written.compare().is_err(), is_wrong);
    }
  }

  #[test]
  fn a_name_is_counted_wherever_it_stands() {
    let account = |number| Address::Account([number; 32]);
    let token = |number| Token::Contract([number; 32]);
    let used = |number, function: &[u8], direct| ContractUse {
      contract: [number; 32],
      function: function.to_vec(),
      direct,
    };
    let mut trust = transaction_of(account(1), Listing::Always);
    trust.row.kind = Kind::ChangeTrust;
    trust.row.other = Some(account(2));
    trust.row.sent = Some(Side {
      token: token(1),
      amount: Amount::Known(5),
    });
    let mut deposit = transaction_of(account(1), Listing::Always);
    deposit.row.kind = Kind::PoolDeposit;
    deposit.row.other = Some(Address::Pool([3; 32]));
    let mut call = transaction_of(account(1), Listing::Always);
    call.row.kind = Kind::ContractCall;
    call.row.other = Some(Address::Contract([4; 32]));
    call.row.function = Some(b"outer".to_vec());
    call.accounts.push(account(5));
    call.contracts = vec![used(4, b"outer", true), used(6, b"inner", false)];

    let mut ledgers = some_ledgers();
    ledgers.truncate(3);
    for ledger in &mut ledgers {
      ledger.transactions.clear();
      ledger.sums = Sums::default();
      ledger.flows.clear();
    }
    ledgers[0].transactions = vec![trust, deposit];
    ledgers[1].transactions = vec![call];
    let sums = &mut ledgers[2].sums;
    sums.tokens.entry(token(2)).or_default().trust_lines_added = 1;
    // the fee is in XLM
    sums.network.transactions[0] = 1;
    sums.network.fees.add(5);
    let mut book = Book::default();
    book.count_fee(account(7), 5);
    ledgers[2].flows = book.close().0;
    assert_eq!(write(&ledgers).compare().unwrap(), [7, 3, 2]);
  }

  #[test]
  fn a_changed_byte_or_a_missing_file_is_noticed() {
    let written = write(&some_ledgers());
    for part in Part::ALL {
      let path = written.path(part);
      let whole = std::fs::read(&path).unwrap();
      for place in [0, whole.len() / 3, whole.len() / 2, whole.len() - 1] {
        let mut bytes = whole.clone();
        bytes[place] ^= 1;
        std::fs::write(&path, bytes).unwrap();
        assert!(written.compare().is_err(), "{} {place}", part.name());
      }
      std::fs::remove_file(&path).unwrap();
      assert!(written.compare().is_err(), "{}", part.name());
      std::fs::write(&path, whole).unwrap();
    }
    written.compare().unwrap();
  }
}
