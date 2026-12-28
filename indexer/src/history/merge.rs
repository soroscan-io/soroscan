use std::path::Path;
use std::slice::Iter;

use crate::error::{Error, Result};
use crate::history::arguments::{ArgumentReader, ArgumentWriter, CallKey};
use crate::history::blocks::Part;
use crate::history::days::{DaysReader, DaysWriter, FlowDay, Line, PairDay, TokenDay};
use crate::history::figures::FiguresReader;
use crate::history::file::Seal;
use crate::history::flows::Flow;
use crate::history::hashes::HashReader;
use crate::history::lists::{Entry, ListReader, Mention};
use crate::history::lives::{LifeReader, LifeWriter};
use crate::history::manifest::Segment;
use crate::history::rows::{Bounds, ROWS_PER_BLOCK, RowReader, StoredRow};
use crate::history::segment::distinct;
use crate::history::stream::{Joined, chained, folded};
use crate::history::sums::{NetworkSums, PairSums, TokenSums};
use crate::history::{figures, hashes, lists, rows};

/// Writes the parts of a segment that says what all sources say together. They
/// must follow each other and share their dictionaries. The same sources give
/// the same bytes every time. Entries go by as a stream, because a part can be
/// larger than the memory.
pub fn write(index: &Path, sources: &[Segment], folder: &Path) -> Result<Vec<(Part, Seal)>> {
  let merge = Merge::new(index, sources, folder)?;
  let mut seals = vec![
    (Part::Hashes, merge.hashes()?),
    (Part::Rows, merge.rows()?),
    (Part::Arguments, merge.arguments()?),
    (Part::Ledgers, merge.figures()?),
    (Part::Days, merge.days()?),
  ];
  let [accounts, contracts, tokens] = merge.standing()?;
  seals.push((Part::Accounts, merge.list(Part::Accounts, &accounts)?));
  seals.push((Part::Contracts, merge.list(Part::Contracts, &contracts)?));
  seals.push((Part::Tokens, merge.list(Part::Tokens, &tokens)?));
  if sources.iter().any(|source| source.has(Part::Lives)) {
    seals.push((Part::Lives, merge.lives()?));
  }
  Ok(seals)
}

struct Merge<'a> {
  index: &'a Path,
  sources: Vec<Source<'a>>,
  folder: &'a Path,
  first_ledger: u32,
  ledgers: u32,
  rows: u32,
  bounds: Bounds,
}

struct Source<'a> {
  segment: &'a Segment,
  /// The number that its first row has in the larger segment.
  first_row: u32,
}

impl<'a> Merge<'a> {
  fn new(index: &'a Path, segments: &'a [Segment], folder: &'a Path) -> Result<Self> {
    let mut sources = Vec::new();
    let mut rows = 0u32;
    let mut bounds = Bounds::default();
    for segment in segments {
      sources.push(Source {
        segment,
        first_row: rows,
      });
      let reader = segment.open(index, RowReader::open)?;
      rows = u32::try_from(reader.rows())
        .ok()
        .and_then(|own| rows.checked_add(own))
        .filter(|rows| *rows <= Entry::LARGEST)
        .ok_or_else(|| Error::Unexpected("a segment has too many rows".to_owned()))?;
      // the last ones are the largest, because dictionaries only grow
      bounds = reader.bounds();
    }
    let first_ledger = segments.first().map_or(0, |first| first.first_ledger);
    let end = segments.last().map_or(0, |last| last.last_ledger);
    Ok(Self {
      index,
      sources,
      folder,
      first_ledger,
      ledgers: end.saturating_sub(first_ledger).saturating_add(1),
      rows,
      bounds,
    })
  }

  fn open<R>(&self, open: impl Fn(&Path, u32) -> Result<R>) -> Result<Vec<R>> {
    let sources = self.sources.iter();
    let readers = sources.map(|source| source.segment.open(self.index, &open));
    readers.collect()
  }

  fn hashes(&self) -> Result<Seal> {
    let readers = self.open(HashReader::open)?;
    let count = readers.iter().map(HashReader::hashes);
    let streams = self.sources.iter().zip(&readers).map(|(source, reader)| {
      let first_ledger = source.segment.first_ledger;
      let before = first_ledger.saturating_sub(self.first_ledger);
      reader.stream().map(move |entry| {
        let entry = entry?;
        Ok(entry.with_ledger(entry.ledger().saturating_add(before)))
      })
    });
    hashes::write(
      self.folder,
      self.first_ledger,
      self.ledgers,
      count.fold(0, u64::saturating_add),
      Joined::new(streams, |entry| *entry),
    )
  }

  fn rows(&self) -> Result<Seal> {
    let rows = || {
      chained(&self.sources, |source| {
        let reader = source.segment.open(self.index, RowReader::open)?;
        Ok(reader.into_stream())
      })
    };
    rows::write(self.folder, self.first_ledger, self.bounds, rows)
  }

  fn figures(&self) -> Result<Seal> {
    let figures = || {
      chained(&self.sources, |source| {
        let reader = source.segment.open(self.index, FiguresReader::open)?;
        Ok(reader.into_stream())
      })
    };
    figures::write(self.folder, self.first_ledger, figures)
  }

  fn arguments(&self) -> Result<Seal> {
    let readers = self.open(ArgumentReader::open)?;
    let streams = self.sources.iter().zip(&readers).map(|(source, reader)| {
      reader.stream().map(|call| {
        let (key, call) = call?;
        let row = key.row.saturating_add(source.first_row);
        Ok((CallKey { row, ..key }, call))
      })
    });
    let mut writer = ArgumentWriter::create(self.folder, self.first_ledger)?;
    for call in Joined::new(streams, |(key, _)| *key) {
      let (key, call) = call?;
      writer.push(key, &call)?;
    }
    writer.finish()
  }

  fn lives(&self) -> Result<Seal> {
    let mut writer = LifeWriter::create(self.folder, self.first_ledger)?;
    let segments = self.sources.iter().map(|source| source.segment);
    for segment in segments.filter(|segment| segment.has(Part::Lives)) {
      for lives in segment.open(self.index, LifeReader::open)?.stream() {
        writer.push(&lives?)?;
      }
    }
    writer.finish()
  }

  fn days(&self) -> Result<Seal> {
    let readers = self.open(DaysReader::open)?;
    let mut out = DaysWriter::create(self.folder, self.first_ledger)?;
    merge_lines::<(u32, NetworkSums)>(&readers, &mut out)?;
    merge_lines::<(TokenDay, TokenSums)>(&readers, &mut out)?;
    merge_lines::<(FlowDay, Flow)>(&readers, &mut out)?;
    merge_lines::<(PairDay, PairSums)>(&readers, &mut out)?;
    out.finish()
  }

  // for each list, then for each source
  fn standing(&self) -> Result<[Vec<Vec<Stands>>; 3]> {
    let mut lists = [Vec::new(), Vec::new(), Vec::new()];
    for source in &self.sources {
      let reader = source.segment.open(self.index, RowReader::open)?;
      for (list, own) in lists.iter_mut().zip(source.standing(&reader)?) {
        list.push(own);
      }
    }
    Ok(lists)
  }

  fn list(&self, part: Part, standing: &[Vec<Stands>]) -> Result<Seal> {
    let readers = self.open(|folder, first| ListReader::open(folder, part, first))?;
    let mentions = || {
      let sources = self.sources.iter().zip(&readers).zip(standing);
      let streams = sources.map(|((source, reader), standing)| source.mentions(reader, standing));
      let joined = Joined::new(streams, |mention: &Mention| mention.entry);
      // a block can hold the last rows of one source and the first ones of
      // the next, and both name it then
      folded(
        joined,
        |one, other| one.entry == other.entry,
        |one, other| one.left_out = one.left_out.saturating_add(other.left_out),
      )
    };
    lists::write(self.folder, part, self.first_ledger, self.rows, mentions)
  }
}

fn merge_lines<L: Line>(readers: &[DaysReader], out: &mut DaysWriter) -> Result<()> {
  let first_days = readers.iter().filter_map(DaysReader::first_day::<L>);
  out.section(first_days.min().unwrap_or(0), || {
    let streams = readers.iter().map(DaysReader::stream::<L>);
    folded(
      Joined::new(streams, L::place),
      |one, other| one.place() == other.place(),
      L::merge,
    )
  })
}

/// Rows of a source keep their order but not their blocks: the larger segment
/// starts a new block somewhere inside each of them. This tells where an id
/// stands in such a block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stands {
  Before,
  Behind,
  Both,
}

impl Source<'_> {
  // in the order in which the lists of the source name the blocks
  fn standing(&self, reader: &RowReader) -> Result<[Vec<Stands>; 3]> {
    let first_row = usize::try_from(self.first_row).unwrap_or(usize::MAX);
    let inside = first_row.checked_rem(ROWS_PER_BLOCK).unwrap_or(0);
    let cut = ROWS_PER_BLOCK.saturating_sub(inside);
    let mut found: [Vec<(Entry, bool)>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    for block in 0..reader.blocks() {
      let rows = reader.block(block)?;
      let number = u32::try_from(block).unwrap_or(u32::MAX);
      let (before, behind) = rows.split_at(cut.min(rows.len()));
      for (rows, is_behind) in [(before, false), (behind, true)] {
        for (found, ids) in found.iter_mut().zip(ids_in(rows)) {
          let entries = ids.into_iter().map(|id| Entry::block(id, number));
          found.extend(entries.map(|entry| (entry, is_behind)));
        }
      }
    }
    Ok(found.map(|mut found| {
      found.sort_unstable();
      let places = found.chunk_by(|(one, _), (other, _)| one == other);
      places.map(stands).collect()
    }))
  }

  fn mentions<'b>(
    &self,
    reader: &'b ListReader,
    standing: &'b [Stands],
  ) -> impl Iterator<Item = Result<Mention>> + 'b {
    let first_row = self.first_row;
    let mut standing = standing.iter();
    reader.stream().flat_map(move |mention| {
      let placed = mention.and_then(|mention| place(mention, first_row, &mut standing));
      let [one, other] = match placed {
        Ok(placed) => placed.map(|mention| mention.map(Ok)),
        Err(error) => [Some(Err(error)), None],
      };
      one.into_iter().chain(other)
    })
  }
}

// of the accounts, contracts and tokens
fn ids_in(rows: &[StoredRow]) -> [Vec<u32>; 3] {
  let accounts = rows.iter().flat_map(StoredRow::accounts);
  let called = rows.iter().filter_map(StoredRow::called);
  let tokens = rows.iter().flat_map(StoredRow::tokens);
  let mut ids = [
    accounts.flatten().collect(),
    called.collect(),
    tokens.flatten().collect(),
  ];
  ids.each_mut().map(distinct)
}

fn stands(places: &[(Entry, bool)]) -> Stands {
  match places {
    [(_, false)] => Stands::Before,
    [(_, true)] => Stands::Behind,
    _ => Stands::Both,
  }
}

// an entry with the numbers of the larger segment, where its block can lie
// across two
fn place(
  mention: Mention,
  first_row: u32,
  standing: &mut Iter<'_, Stands>,
) -> Result<[Option<Mention>; 2]> {
  let (id, number) = (mention.entry.id(), mention.entry.number());
  if mention.entry.is_single() {
    let entry = Entry::single(id, number.saturating_add(first_row));
    return Ok([Some(Mention { entry, ..mention }), None]);
  }
  let rows_per_block = u32::try_from(ROWS_PER_BLOCK).unwrap_or(1);
  let blocks_before = first_row.checked_div(rows_per_block).unwrap_or(0);
  let block = number.saturating_add(blocks_before);
  let one = Mention {
    entry: Entry::block(id, block),
    ..mention
  };
  let other = Mention {
    entry: Entry::block(id, block.saturating_add(1)),
    ..mention
  };
  Ok(match standing.next() {
    Some(Stands::Before) => [Some(one), None],
    Some(Stands::Behind) => [Some(other), None],
    Some(Stands::Both) => [
      Some(one),
      Some(Mention {
        left_out: 0,
        ..other
      }),
    ],
    None => {
      let reason = format!("a list names block {number} for id {id}, which does not stand there");
      return Err(Error::Unexpected(reason));
    }
  })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::manifest::Manifest;
  use crate::history::model::{Address, Listing};
  use crate::history::reference::{Said, read, read_all};
  use crate::history::rows::Other;
  use crate::history::sample::{
    ledgers, parts, reopened, some_ledgers, store, transaction_of, with_failures, without_lives,
  };
  use proptest::prelude::*;
  use std::collections::BTreeSet;

  // how many addresses, tokens and functions a segment uses
  fn names_in(said: &Said) -> [usize; 3] {
    let mut names = [BTreeSet::new(), BTreeSet::new(), BTreeSet::new()];
    let [addresses, tokens, functions] = &mut names;
    for row in said.rows.values() {
      addresses.extend([Some(row.source), row.other].into_iter().flatten());
      if let Other::Pool(id) = row.shape.other {
        addresses.insert(id);
      }
    }
    addresses.extend(
      said
        .accounts
        .iter()
        .chain(&said.contracts)
        .map(|(id, _, _)| id),
    );
    tokens.extend(said.tokens.iter().map(|(id, _, _)| id));
    functions.extend(said.contracts.iter().map(|(_, _, note)| note / 2));
    let called = said.rows.values().filter_map(|row| row.shape.function);
    functions.extend(called);
    for (what, ids, _) in said.days.keys() {
      match *what {
        "network" => {}
        "token" => tokens.extend(&ids[..1]),
        "flow" => {
          addresses.insert(ids[0]);
          tokens.insert(ids[1]);
        }
        _ => tokens.extend(ids),
      }
    }
    names.map(|names| names.len())
  }

  // merges everything into one segment and compares it with its sources
  fn check(parts: &[&[LedgerFacts]]) {
    let folder = Folder::create();
    store(folder.path(), parts, false);
    let sources = Manifest::existing(folder.path()).unwrap().segments;
    let said = read_all(folder.path());
    let names = |segment: &Segment| {
      let counts = &segment.counts;
      [counts.addresses, counts.tokens, counts.functions]
        .map(|names| usize::try_from(names).unwrap())
    };
    for segment in &sources {
      assert_eq!(names(segment), names_in(&read(folder.path(), segment)));
    }
    let index = reopened(folder.path()).merge(0..sources.len()).unwrap();
    let [merged] = index.manifest().segments.as_slice() else {
      panic!("{} segments", index.manifest().segments.len());
    };
    merged.check_files(folder.path()).unwrap();
    let names_folder = folder.path().join("names");
    merged.check_names(&names_folder, [0; 3]).unwrap();
    assert_eq!(merged.pages(), sources[sources.len() - 1].pages());
    assert_eq!(read(folder.path(), merged), said);
    assert_eq!(names(merged), names_in(&said));
  }

  #[test]
  fn ids_beyond_those_of_the_first_source_fit() {
    let mut ledgers = some_ledgers();
    ledgers.truncate(2);
    // more than a page of the dictionary holds
    let accounts = (0..200).map(|number| Address::Account([number; 32]));
    let transactions = accounts.map(|account| transaction_of(account, Listing::Always));
    ledgers[1].transactions = transactions.collect();
    check(&[&ledgers[..1], &ledgers[1..]]);
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]
    #[test]
    fn a_merged_segment_says_what_its_sources_say(
      mut ledgers in ledgers().prop_map(with_failures),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 1..8),
      without in prop::collection::vec(any::<bool>(), 15),
    ) {
      // a segment of nothing but such ledgers has no file for lives
      for (ledger, without) in ledgers.iter_mut().zip(without) {
        if without {
          without_lives(ledger);
        }
      }
      let parts = parts(&ledgers, &cuts);
      if parts.len() > 1 {
        check(&parts);
      }
    }

    // so the writers for one chunk and for a merge agree on every byte
    #[test]
    fn a_segment_alone_comes_out_as_it_was(ledgers in ledgers().prop_map(with_failures)) {
      let folder = Folder::create();
      store(folder.path(), &[&ledgers], false);
      let mut segment = Manifest::existing(folder.path()).unwrap().segments.remove(0);
      let files = segment.files.clone();
      let again = Folder::create();
      let seals = write(folder.path(), std::slice::from_ref(&segment), again.path()).unwrap();
      segment.set_files(seals);
      prop_assert_eq!(segment.files, files);
    }
  }
}
