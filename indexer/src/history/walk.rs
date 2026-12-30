use crate::error::{Error, Result};
use crate::history::lists::{Entry, Group, ListReader, Single};
use crate::history::rows::{ROWS_PER_BLOCK, RowReader, StoredRow};

/// A row of an id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
  pub number: usize,
  pub row: StoredRow,
  /// What the list says about it, when the id does not stand in the row.
  pub note: Option<u32>,
}

/// Walks back through the rows of one id in a segment, block by block. Each
/// step takes the last block that is left, so no row comes twice and the walk
/// ends.
pub struct Walk<'a> {
  rows: &'a RowReader,
  id: u32,
  stands_in: fn(&StoredRow, u32) -> bool,
  blocks: Backward<'a>,
  singles: Backward<'a>,
  // only rows before this one are wanted
  end: usize,
}

impl<'a> Walk<'a> {
  /// `stands_in` tells whether an id stands in a row itself.
  pub fn new(
    rows: &'a RowReader,
    list: &'a ListReader,
    id: u32,
    end: usize,
    stands_in: fn(&StoredRow, u32) -> bool,
  ) -> Self {
    let backward = |end: usize, entry, entries| Backward {
      list,
      id,
      entry,
      entries,
      end: u32::try_from(end).unwrap_or(u32::MAX),
      waiting: Vec::new(),
    };
    let blocks = |group: Group| {
      let blocks = group.blocks.into_iter();
      blocks.map(|row| Single { row, note: 0 }).collect()
    };
    Self {
      rows,
      id,
      stands_in,
      blocks: backward(end.div_ceil(ROWS_PER_BLOCK), Entry::block, blocks),
      singles: backward(end, Entry::single, |group| group.singles),
      end,
    }
  }

  /// Leaves out the rows that the list names because the id does not stand in
  /// them. A contract called by others has millions of them.
  pub fn only_where_it_stands(mut self) -> Self {
    self.singles.end = 0;
    self
  }

  /// The wanted rows of the next block that has any, the last one first.
  pub fn next_block(&mut self) -> Result<Option<Vec<Found>>> {
    let named = self.singles.last()?.map(|row| row / ROWS_PER_BLOCK);
    let Some(block) = self.blocks.last()?.max(named) else {
      return Ok(None);
    };
    let first = block.saturating_mul(ROWS_PER_BLOCK);
    let stands_there = self.blocks.take(block)?.is_some();
    let mut found = Vec::new();
    for (place, row) in self.rows.block(block)?.into_iter().enumerate().rev() {
      let number = first.saturating_add(place);
      let note = self.singles.take(number)?.map(|single| single.note);
      let stands_here = stands_there && number < self.end && (self.stands_in)(&row, self.id);
      if note.is_some() || stands_here {
        found.push(Found { number, row, note });
      }
    }
    if self.singles.last()?.is_some_and(|row| row >= first) {
      let reason = format!("a list names a row that block {block} does not have");
      return Err(Error::Unexpected(reason));
    }
    Ok(Some(found))
  }

  /// The first row of the id in the whole segment, without a walk to it.
  pub fn first(&self) -> Result<Option<Found>> {
    let list = self.blocks.list;
    let numbers = list.first(self.id)?;
    let [named, single] = numbers.map(|number| usize::try_from(number?).ok());
    let single = single.map(|row| row / ROWS_PER_BLOCK);
    let Some(block) = named.into_iter().chain(single).min() else {
      return Ok(None);
    };
    let end = block.saturating_add(1).saturating_mul(ROWS_PER_BLOCK);
    let mut walk = Self::new(self.rows, list, self.id, end, self.stands_in);
    let mut found = walk.next_block()?.unwrap_or_default();
    let stands_there = found.iter().any(|found| found.note.is_none());
    match found.pop() {
      Some(first) if stands_there || named != Some(block) => Ok(Some(first)),
      _ => {
        let id = self.id;
        let reason = format!("a list names block {block} for id {id}, which does not stand there");
        Err(Error::Unexpected(reason))
      }
    }
  }
}

/// Takes the entries of an id from the end of its list, which it reads in
/// parts. Only one kind of entry: blocks, or single rows.
struct Backward<'a> {
  list: &'a ListReader,
  id: u32,
  entry: fn(u32, u32) -> Entry,
  entries: fn(Group) -> Vec<Single>,
  // everything from this number on was read
  end: u32,
  waiting: Vec<Single>,
}

impl Backward<'_> {
  fn last(&mut self) -> Result<Option<usize>> {
    if self.waiting.is_empty() && self.end > 0 {
      let group = self.list.before((self.entry)(self.id, self.end))?;
      self.waiting = (self.entries)(group);
      self.end = self.waiting.first().map_or(0, |first| first.row);
    }
    let last = self.waiting.last().map(|last| last.row);
    Ok(last.and_then(|number| usize::try_from(number).ok()))
  }

  fn take(&mut self, number: usize) -> Result<Option<Single>> {
    if self.last()? != Some(number) {
      return Ok(None);
    }
    Ok(self.waiting.pop())
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::blocks::Part;
  use crate::history::file::tests::Folder;
  use crate::history::lists::{self, Mention};
  use crate::history::rows::{self, Bounds, Position};
  use proptest::prelude::*;
  use std::collections::{BTreeMap, BTreeSet};

  // stands in every row that has no other source
  const MOST: u32 = 4;

  type Entries = BTreeMap<Entry, u32>;

  /// Rows, and the ids that take part in them.
  #[derive(Debug, Clone)]
  struct Made {
    rows: u32,
    standing: BTreeMap<u32, BTreeSet<u32>>,
    // in which rows an id takes part without standing there, with a note
    named: BTreeMap<u32, BTreeMap<u32, u32>>,
  }

  impl Made {
    fn source(&self, row: u32) -> u32 {
      let mut standing = self.standing.iter();
      let own = standing.find(|(_, rows)| rows.contains(&row));
      own.map_or(MOST, |(id, _)| *id)
    }

    // the simplest way to find the rows of an id
    fn wanted(&self, id: u32) -> Vec<(u32, Option<u32>)> {
      let note = |row| self.named.get(&id)?.get(&row).copied();
      let rows = (0..self.rows).map(|row| (row, note(row)));
      let own = rows.filter(|(row, note)| note.is_some() || self.source(*row) == id);
      own.collect()
    }

    fn entries(&self) -> Entries {
      let mut entries = Entries::new();
      for row in 0..self.rows {
        entries.insert(Entry::block(self.source(row), row / 512), 0);
      }
      for (id, rows) in &self.named {
        let singles = rows.iter();
        entries.extend(singles.map(|(row, note)| (Entry::single(*id, *row), *note)));
      }
      entries
    }

    // the list can name more rows than there are
    fn write(&self, folder: &Folder, entries: &Entries) -> (RowReader, ListReader) {
      let row = |number| {
        Ok(StoredRow {
          position: Position {
            ledger: 64_000 + number / 7,
            place: number % 7,
          },
          source: self.source(number),
          ..StoredRow::default()
        })
      };
      let mention = |(entry, note): (&Entry, &u32)| {
        Ok(Mention {
          entry: *entry,
          note: Some(*note),
          left_out: 0,
        })
      };
      let bounds = Bounds {
        addresses: 20,
        ..Bounds::default()
      };
      let (path, part) = (folder.path(), Part::Accounts);
      rows::write(path, 64_000, bounds, || (0..self.rows).map(row)).unwrap();
      let mentions = || entries.iter().map(mention);
      lists::write(path, part, 64_000, self.rows + 1000, mentions).unwrap();
      let list = ListReader::open(path, part, 64_000);
      (RowReader::open(path, 64_000).unwrap(), list.unwrap())
    }
  }

  fn walk((rows, list): &(RowReader, ListReader), id: u32, end: usize) -> Walk<'_> {
    Walk::new(rows, list, id, end, |row, id| row.source == id)
  }

  fn short(found: &Found) -> (u32, Option<u32>) {
    (u32::try_from(found.number).unwrap(), found.note)
  }

  prop_compose! {
    fn made()(rows in 1u32..3000)(
      rows in Just(rows),
      standing in prop::collection::btree_map(
        3u32..7,
        prop::collection::btree_set(0..rows, 0..4),
        0..4,
      ),
      named in prop::collection::btree_map(
        3u32..7,
        prop_oneof![
          3 => prop::collection::btree_map(0..rows, 0u32..9, 0..4),
          1 => prop::collection::btree_map(0..rows, 0u32..9, 0..2500),
        ],
        0..4,
      ),
    ) -> Made {
      let mut made = Made { rows, standing, named: BTreeMap::new() };
      for (id, mut rows) in named {
        rows.retain(|row, _| made.source(*row) != id);
        made.named.insert(id, rows);
      }
      made
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(60))]
    #[test]
    fn the_first_row_is_the_one_with_which_a_walk_ends(
      made in made(),
      middle in any::<prop::sample::Index>(),
    ) {
      let folder = Folder::create();
      let files = made.write(&folder, &made.entries());
      let rows = files.0.rows();
      for id in 2..8 {
        let mut wanted = made.wanted(id);
        for end in [middle.index(rows), rows] {
          let first = walk(&files, id, end).first().unwrap();
          prop_assert_eq!(first.as_ref().map(short), wanted.first().copied());
        }
        let mut walk = walk(&files, id, rows);
        let mut found = Vec::new();
        while let Some(block) = walk.next_block().unwrap() {
          found.extend(block.iter().map(short));
        }
        wanted.reverse();
        prop_assert_eq!(found, wanted);
      }
    }
  }

  #[test]
  fn a_list_with_a_wrong_beginning_is_an_error() {
    // three blocks of rows, and nothing of the id in the first one
    let made = Made {
      rows: 1500,
      standing: BTreeMap::from([(5, BTreeSet::from([700, 1400]))]),
      named: BTreeMap::from([(5, BTreeMap::from([(650, 3), (1300, 2)]))]),
    };
    let first = |without: bool, wrong: &[Entry]| {
      let mut entries = made.entries();
      entries.retain(|entry, _| !without || entry.id() != 5);
      entries.extend(wrong.iter().map(|entry| (*entry, 1)));
      let folder = Folder::create();
      let first = walk(&made.write(&folder, &entries), 5, 1500).first();
      first.map(|first| first.as_ref().map(short))
    };
    assert_eq!(first(false, &[]).unwrap(), Some((650, Some(3))));
    assert_eq!(first(true, &[]).unwrap(), None);
    assert_eq!(
      first(true, &[Entry::block(5, 1)]).unwrap(),
      Some((700, None))
    );
    for (without, wrong) in [
      (false, vec![Entry::block(5, 0)]),
      (false, vec![Entry::block(5, 0), Entry::single(5, 40)]),
      (true, vec![Entry::block(5, 3)]),
      (true, vec![Entry::single(5, 1500)]),
      (true, vec![Entry::single(5, 1536)]),
    ] {
      assert!(first(without, &wrong).is_err(), "{wrong:?}");
    }
  }
}
