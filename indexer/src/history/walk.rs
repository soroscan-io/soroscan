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
