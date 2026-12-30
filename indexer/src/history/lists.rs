use std::ops::Range;
use std::path::Path;

use foldhash::HashMap;

use crate::error::{Error, Result};
use crate::history::blocks::{BlockReader, BlockWriter, Part};
use crate::history::coder::{Coder, Decoder, Encoder, NUMBER_MODELS, Odds, Survey};
use crate::history::file::Seal;
use crate::history::packed::{Packer, Unpacker};
use crate::history::ranking::{RANK_MODELS, Ranking};
use crate::history::rows::ROWS_PER_BLOCK;
use crate::history::stream::{Items, for_blocks};

pub const ENTRIES_PER_BLOCK: usize = 1024;
const SURVEYED_BLOCKS: usize = 512;

const NUMBER_BITS: u32 = 31;
const NUMBER_MASK: u64 = (1 << NUMBER_BITS) - 1;

/// One entry of a list. Most of the time the id stands in the row itself, so
/// it is enough to know the block of the row, which has to be read anyway.
/// Where it does not, the list names the row. Sorts by id, blocks first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Entry(u64);

impl Entry {
  /// Largest number of a block or row.
  pub const LARGEST: u32 = (1 << NUMBER_BITS) - 1;

  pub fn block(id: u32, block: u32) -> Self {
    Self((u64::from(id) << 32) | (u64::from(block) & NUMBER_MASK))
  }

  pub fn single(id: u32, row: u32) -> Self {
    Self((u64::from(id) << 32) | (1 << NUMBER_BITS) | (u64::from(row) & NUMBER_MASK))
  }

  pub fn id(self) -> u32 {
    u32::try_from(self.0 >> 32).unwrap_or(0)
  }

  pub fn is_single(self) -> bool {
    (self.0 >> NUMBER_BITS) & 1 == 1
  }

  pub fn number(self) -> u32 {
    u32::try_from(self.0 & NUMBER_MASK).unwrap_or(0)
  }
}

/// A row that a list names, with a number that says more about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Single {
  pub row: u32,
  pub note: u32,
}

/// The entries of one id, or a part of them when they do not fit into one
/// block.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Group {
  pub id: u32,
  /// Transactions of this id that have no row. Stands in its first part only.
  pub left_out: u32,
  pub blocks: Vec<u32>,
  pub singles: Vec<Single>,
}

impl Group {
  fn mentions(self, has_notes: bool) -> impl Iterator<Item = Mention> {
    let id = self.id;
    let mut left_out = self.left_out;
    let blocks = self.blocks.into_iter();
    let blocks = blocks.map(move |block| (Entry::block(id, block), 0));
    let singles = self.singles.into_iter();
    let singles = singles.map(move |single| (Entry::single(id, single.row), single.note));
    blocks.chain(singles).map(move |(entry, note)| Mention {
      entry,
      note: has_notes.then_some(note),
      left_out: std::mem::take(&mut left_out),
    })
  }
}

/// An entry on its way into a file or out of one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mention {
  pub entry: Entry,
  /// None in lists that have no notes.
  pub note: Option<u32>,
  /// Transactions of the id that have no row. What all mentions of an id say
  /// about them is added up.
  pub left_out: u32,
}

// how far apart numbers are on average decides which models a gap uses
const SPREADS: usize = 33;
// and whether the gap before was as usual, short or very short
const PACES: usize = 3;
const GAP_MODELS: usize = SPREADS * PACES * NUMBER_MODELS;

mod models {
  use super::{GAP_MODELS, NUMBER_MODELS, RANK_MODELS};
  pub const ID: usize = 0;
  pub const LEFT_OUT: usize = ID + NUMBER_MODELS;
  pub const BLOCKS: usize = LEFT_OUT + NUMBER_MODELS;
  pub const SINGLES: usize = BLOCKS + NUMBER_MODELS;
  pub const BLOCK_GAPS: usize = SINGLES + 2 * NUMBER_MODELS;
  pub const SINGLE_GAPS: usize = BLOCK_GAPS + GAP_MODELS;
  pub const SAME_NOTE: usize = SINGLE_GAPS + GAP_MODELS;
  pub const NOTE: usize = SAME_NOTE + 1;
  pub const END: usize = NOTE + RANK_MODELS;
}

/// What a reader needs before it can read a block of lists.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Tables {
  // every number in an entry is below these
  row_blocks: u32,
  rows: u32,
  /// Notes are below this.
  note_bound: u32,
  notes: Ranking<u32>,
}

impl Tables {
  /// Both directions: writes `group`, or reads one and ignores it.
  fn code_group(&self, coder: &mut impl Coder, start: Entry, group: &Group) -> Option<Group> {
    let gap = coder.number(models::ID, group.id.wrapping_sub(start.id()).into());
    let id = start.id().checked_add(u32::try_from(gap).ok()?)?;
    let left_out = coder.number(models::LEFT_OUT, group.left_out.into());
    let blocks = coder.number(models::BLOCKS, u64::try_from(group.blocks.len()).ok()?);
    let context = usize::from(blocks == 0).wrapping_mul(NUMBER_MODELS);
    let singles = coder.number(
      models::SINGLES.wrapping_add(context),
      u64::try_from(group.singles.len()).ok()?,
    );
    // only the first number of a file block is known from its key
    let first = |single| {
      let known = gap == 0 && start.is_single() == single;
      if known { start.number() } else { 0 }
    };
    let blocks = code_numbers(
      coder,
      models::BLOCK_GAPS,
      first(false)..self.row_blocks,
      blocks,
      |place| group.blocks.get(place).copied(),
    )?;
    let rows = code_numbers(
      coder,
      models::SINGLE_GAPS,
      first(true)..self.rows,
      singles,
      |place| group.singles.get(place).map(|single| single.row),
    )?;
    Some(Group {
      id,
      left_out: u32::try_from(left_out).ok()?,
      blocks,
      singles: self.code_notes(coder, &rows, &group.singles)?,
    })
  }

  // a contract is mostly called with the function it was called with before
  fn code_notes(
    &self,
    coder: &mut impl Coder,
    rows: &[u32],
    singles: &[Single],
  ) -> Option<Vec<Single>> {
    let mut last = (self.note_bound < 2).then_some(0);
    let mut out = Vec::with_capacity(rows.len());
    for (place, row) in rows.iter().enumerate() {
      let given = singles.get(place).map_or(0, |single| single.note);
      let note = match last {
        Some(last) if self.note_bound < 2 => last,
        Some(last) if coder.bit(models::SAME_NOTE, last == given) => last,
        _ => self.code_note(coder, given),
      };
      last = Some(note);
      out.push(Single { row: *row, note });
    }
    Some(out)
  }

  fn code_block(&self, coder: &mut impl Coder, mut start: Entry, groups: &[Group]) -> Result<()> {
    for group in groups {
      if self.code_group(coder, start, group).is_none() {
        let reason = format!("the list of id {} points outside its segment", group.id);
        return Err(Error::Unexpected(reason));
      }
      start = Entry::block(group.id.saturating_add(1), 0);
    }
    Ok(())
  }

  fn code_note(&self, coder: &mut impl Coder, note: u32) -> u32 {
    let ranked = self.notes.code(coder, models::NOTE, Some(&note));
    ranked.unwrap_or_else(|| coder.below(self.note_bound, note))
  }
}

// The last number comes first, because a part of a long list covers only a
// part of the range.
fn code_numbers(
  coder: &mut impl Coder,
  models: usize,
  range: Range<u32>,
  count: u64,
  given: impl Fn(usize) -> Option<u32>,
) -> Option<Vec<u32>> {
  let count = usize::try_from(count).ok()?;
  let Some(before_last) = count.checked_sub(1) else {
    return Some(Vec::new());
  };
  if count > ENTRIES_PER_BLOCK {
    return None;
  }
  let mut gaps = Gaps { models, pace: 0 };
  let top = range.end.checked_sub(1)?;
  let unused = top.wrapping_sub(given(before_last).unwrap_or(0));
  let room = range.end.checked_sub(range.start)?;
  let last = top.checked_sub(gaps.code(coder, room, count, unused)?)?;

  let mut next = range.start;
  let mut out = Vec::with_capacity(count);
  for place in 0..before_last {
    let gap = given(place).unwrap_or(0).wrapping_sub(next);
    let room = last.checked_sub(next)?;
    let number = next.checked_add(gaps.code(coder, room, count.saturating_sub(place), gap)?)?;
    out.push(number);
    next = number.checked_add(1)?;
  }
  out.push(last);
  Some(out)
}

struct Gaps {
  models: usize,
  pace: usize,
}

impl Gaps {
  // `room` numbers are possible, and `left` of them are still to come
  fn code(&mut self, coder: &mut impl Coder, room: u32, left: usize, gap: u32) -> Option<u32> {
    let left = u32::try_from(left).ok()?;
    let spread = bit_length(room.checked_div(left).unwrap_or(0));
    let context = spread.wrapping_mul(PACES).wrapping_add(self.pace);
    let models = self
      .models
      .wrapping_add(context.wrapping_mul(NUMBER_MODELS));
    let gap = u32::try_from(coder.number(models, gap.into())).ok()?;
    self.pace = match spread.saturating_sub(bit_length(gap)) {
      0 | 1 => 0,
      2..=4 => 1,
      _ => 2,
    };
    Some(gap)
  }
}

fn bit_length(value: u32) -> usize {
  let size = value
    .checked_ilog2()
    .map_or(0, |size| size.saturating_add(1));
  usize::try_from(size).unwrap_or(0)
}

// what has to be known of all mentions before the first one is written
#[derive(Default)]
struct Uses {
  entries: usize,
  notes: HashMap<u32, u32>,
  note_bound: u32,
  // by id
  left_out: HashMap<u32, u32>,
}

impl Uses {
  fn add(&mut self, mention: &Mention) {
    self.entries = self.entries.saturating_add(1);
    if mention.left_out > 0 {
      let count = self.left_out.entry(mention.entry.id()).or_default();
      *count = count.saturating_add(mention.left_out);
    }
    let Some(note) = mention.note else {
      return;
    };
    self.note_bound = self.note_bound.max(note.saturating_add(1));
    if mention.entry.is_single() {
      let count = self.notes.entry(note).or_default();
      *count = count.saturating_add(1);
    }
  }
}

fn groups_of(mentions: &[Mention]) -> Vec<Group> {
  let mut groups: Vec<Group> = Vec::new();
  for own in mentions.chunk_by(|one, other| one.entry.id() == other.entry.id()) {
    let mut group = Group::default();
    for Mention { entry, note, .. } in own {
      group.id = entry.id();
      if entry.is_single() {
        let (row, note) = (entry.number(), note.unwrap_or(0));
        group.singles.push(Single { row, note });
      } else {
        group.blocks.push(entry.number());
      }
    }
    groups.push(group);
  }
  groups
}

/// Writes all lists of one part of a segment that has so many rows. `mentions`
/// is asked for them three times, sorted by their entries, because what they
/// have in common stands before them in the file.
pub fn write<I: Iterator<Item = Result<Mention>>>(
  folder: &Path,
  part: Part,
  first_ledger: u32,
  rows: u32,
  mentions: impl Fn() -> I,
) -> Result<Seal> {
  let mut uses = Uses::default();
  for mention in mentions() {
    uses.add(&mention?);
  }
  let rows_per_block = u32::try_from(ROWS_PER_BLOCK).unwrap_or(1);
  let tables = Tables {
    row_blocks: rows.div_ceil(rows_per_block).max(1),
    rows,
    note_bound: uses.note_bound,
    notes: Ranking::new(uses.notes),
  };
  let blocks = uses.entries.div_ceil(ENTRIES_PER_BLOCK);
  let every = blocks.div_ceil(SURVEYED_BLOCKS).max(1);
  let mut survey = Survey::new(models::END);
  for_groups(mentions(), &uses.left_out, |number, start, groups| {
    if number.is_multiple_of(every) {
      tables.code_block(&mut survey, start, groups)?;
    }
    Ok(())
  })?;
  let odds = survey.odds();
  let mut out = BlockWriter::create(folder, part, first_ledger)?;
  for_groups(mentions(), &uses.left_out, |_, start, groups| {
    let mut encoder = Encoder::new(&odds);
    tables.code_block(&mut encoder, start, groups)?;
    out.push(start.0, &encoder.finish())
  })?;
  let mut head = Packer::default();
  head.number(u64::try_from(uses.entries).unwrap_or(u64::MAX));
  head.bytes(&tables.pack());
  head.bytes(&odds.pack());
  out.finish(&head.0)
}

// hands out the entries of each file block as groups
fn for_groups(
  mentions: impl Iterator<Item = Result<Mention>>,
  left_out: &HashMap<u32, u32>,
  mut work: impl FnMut(usize, Entry, &[Group]) -> Result<()>,
) -> Result<()> {
  let mut last_id = None;
  for_blocks(mentions, ENTRIES_PER_BLOCK, |number, block| {
    let mut groups = groups_of(block);
    for group in &mut groups {
      // only the first part of a list says it
      if last_id != Some(group.id) {
        group.left_out = left_out.get(&group.id).copied().unwrap_or(0);
      }
      last_id = Some(group.id);
    }
    let start = block.first().map_or(Entry(0), |first| first.entry);
    work(number, start, &groups)
  })
}

const TABLE_MODELS: usize = 2 * NUMBER_MODELS;

impl Tables {
  fn pack(&self) -> Vec<u8> {
    let mut encoder = Encoder::new(&Odds::even(TABLE_MODELS));
    self.code(&mut encoder);
    encoder.finish()
  }

  fn unpack(bytes: &[u8]) -> Option<Self> {
    let blank = Self {
      row_blocks: 0,
      rows: 0,
      note_bound: 0,
      notes: Ranking::empty(),
    };
    blank.code(&mut Decoder::new(&Odds::even(TABLE_MODELS), bytes))
  }

  /// Both directions: writes `self`, or reads one and ignores it.
  fn code(&self, coder: &mut impl Coder) -> Option<Self> {
    let mut bound = |value: u32| u32::try_from(coder.number(0, value.into())).ok();
    let row_blocks = bound(self.row_blocks)?;
    let rows = bound(self.rows)?;
    let note_bound = bound(self.note_bound)?;
    let notes = self.notes.code_table(coder, 0, |coder, last, note| {
      let last = last.copied().unwrap_or(0);
      let gap = note.map_or(0, |note| note.wrapping_sub(last));
      let gap = coder.number(NUMBER_MODELS, gap.into());
      last.checked_add(u32::try_from(gap).ok()?)
    })?;
    Some(Self {
      row_blocks,
      rows,
      note_bound,
      notes,
    })
  }
}

#[derive(Debug)]
pub struct ListReader {
  blocks: BlockReader,
  entries: usize,
  tables: Tables,
  odds: Odds,
}

impl ListReader {
  pub fn open(folder: &Path, part: Part, first_ledger: u32) -> Result<Self> {
    let blocks = BlockReader::open(folder, part, first_ledger)?;
    let mut head = Unpacker(blocks.head());
    let mut read = || {
      let entries = head.number()?;
      let tables = Tables::unpack(head.bytes()?)?;
      Some((entries, tables, Odds::unpack(models::END, head.bytes()?)))
    };
    let Some((entries, tables, odds)) = read() else {
      return Err(blocks.damaged("has an unknown head"));
    };
    Ok(Self {
      blocks,
      entries,
      tables,
      odds,
    })
  }

  pub fn blocks(&self) -> usize {
    self.blocks.blocks()
  }

  /// All entries in order. The first one of an id says how many of its
  /// transactions have no row.
  pub fn stream(&self) -> impl Iterator<Item = Result<Mention>> {
    let has_notes = self.tables.note_bound > 0;
    Items::new(self.blocks(), move |block| {
      let groups = self.groups(block)?.into_iter();
      Ok(groups.flat_map(|group| group.mentions(has_notes)).collect())
    })
  }

  pub fn groups(&self, block: usize) -> Result<Vec<Group>> {
    let key = self.blocks.key(block).unwrap_or(0);
    let bytes = self.blocks.read(block)?;
    let before = block.saturating_mul(ENTRIES_PER_BLOCK);
    let entries = self.entries.saturating_sub(before).min(ENTRIES_PER_BLOCK);
    self
      .decode(Entry(key), entries, &bytes)
      .ok_or_else(|| self.blocks.damaged("holds a list that cannot be"))
  }

  fn decode(&self, key: Entry, entries: usize, bytes: &[u8]) -> Option<Vec<Group>> {
    let mut decoder = Decoder::new(&self.odds, bytes);
    let blank = Group::default();
    let mut start = key;
    let mut left = entries;
    let mut groups = Vec::new();
    while left > 0 {
      let group = self.tables.code_group(&mut decoder, start, &blank)?;
      let size = group.blocks.len().saturating_add(group.singles.len());
      if size == 0 {
        return None;
      }
      left = left.checked_sub(size)?;
      start = Entry::block(group.id.checked_add(1)?, 0);
      groups.push(group);
    }
    Some(groups)
  }

  /// The entries of an id before `end`, as many as stand in one file block,
  /// the nearest ones first of all. Asking again with the first of them gives
  /// those before, until nothing is left.
  pub fn before(&self, end: Entry) -> Result<Group> {
    let Some(block) = self.blocks.blocks_below(end.0).checked_sub(1) else {
      return Ok(Group::default());
    };
    let groups = self.groups(block)?;
    let group = groups.into_iter().find(|group| group.id == end.id());
    let mut group = group.unwrap_or_default();
    let id = group.id;
    group.blocks.retain(|block| Entry::block(id, *block) < end);
    group
      .singles
      .retain(|single| Entry::single(id, single.row) < end);
    Ok(group)
  }

  /// The number of the first block and that of the first single row of an id.
  pub fn first(&self, id: u32) -> Result<[Option<u32>; 2]> {
    let own = |entry: Option<Entry>| entry.filter(|entry| entry.id() == id);
    let first = own(self.next(Entry::block(id, 0))?);
    let block = first.filter(|first| !first.is_single());
    let single = match block {
      Some(_) => own(self.next(Entry::single(id, 0))?),
      None => first,
    };
    Ok([block, single].map(|entry| entry.map(Entry::number)))
  }

  // the first entry from `start` on, of any id
  fn next(&self, start: Entry) -> Result<Option<Entry>> {
    let block = self.blocks.blocks_below(start.0);
    if let Some(before) = block.checked_sub(1) {
      let groups = self.groups(before)?.into_iter();
      let mut entries = groups.flat_map(|group| group.mentions(false));
      if let Some(found) = entries.find(|mention| mention.entry >= start) {
        return Ok(Some(found.entry));
      }
    }
    Ok(self.blocks.key(block).map(Entry))
  }

  /// How many transactions of an id have no row.
  pub fn left_out(&self, id: u32) -> Result<u32> {
    let start = self.blocks.blocks_below(Entry::block(id, 0).0);
    for block in [start.checked_sub(1), Some(start)].into_iter().flatten() {
      if block >= self.blocks() {
        continue;
      }
      let groups = self.groups(block)?;
      let own = groups.iter().find(|group| group.id == id);
      if let Some(group) = own.filter(|group| group.left_out > 0) {
        return Ok(group.left_out);
      }
    }
    Ok(0)
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;
  use std::collections::BTreeMap;

  const ROWS: u32 = 2_048_000;
  const ROW_BLOCKS: u32 = 4000;

  #[derive(Debug, Clone, Default, PartialEq)]
  struct Wanted {
    left_out: u32,
    blocks: Vec<u32>,
    singles: Vec<(u32, u32)>,
  }

  fn wanted() -> impl Strategy<Value = Wanted> {
    let blocks = prop_oneof![
      4 => prop::collection::btree_set(0..ROW_BLOCKS, 0..4),
      1 => prop::collection::btree_set(0..ROW_BLOCKS, 0..2500),
    ];
    let singles = prop_oneof![
      4 => prop::collection::btree_map(0..ROWS, 0u32..40, 0..4),
      1 => prop::collection::btree_map(1000u32..5000, 0u32..3, 0..2500),
    ];
    (
      prop_oneof![3 => Just(0u32), 1 => 1u32..9999],
      blocks,
      singles,
    )
      .prop_map(|(left_out, blocks, singles)| Wanted {
        left_out: if blocks.is_empty() && singles.is_empty() {
          0
        } else {
          left_out
        },
        blocks: blocks.into_iter().collect(),
        singles: singles.into_iter().collect(),
      })
  }

  fn write_all(lists: &BTreeMap<u32, Wanted>, folder: &Folder) -> ListReader {
    let mut mentions = Vec::new();
    for (id, list) in lists {
      let start = mentions.len();
      let mention = |entry, note| Mention {
        entry,
        note: Some(note),
        left_out: 0,
      };
      let blocks = list.blocks.iter();
      mentions.extend(blocks.map(|block| mention(Entry::block(*id, *block), 0)));
      let singles = list.singles.iter();
      mentions.extend(singles.map(|(row, note)| mention(Entry::single(*id, *row), *note)));
      // said in two parts, as two segments would say it
      if let [first, ..] = &mut mentions[start..] {
        first.left_out = list.left_out / 3;
      }
      if let [.., last] = &mut mentions[start..] {
        last.left_out += list.left_out - list.left_out / 3;
      }
    }
    let mentions = || mentions.iter().copied().map(Ok);
    write(folder.path(), Part::Contracts, 64_000, ROWS, mentions).unwrap();
    ListReader::open(folder.path(), Part::Contracts, 64_000).unwrap()
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(40))]
    #[test]
    fn lists_come_back_whole(lists in prop::collection::btree_map(0u32..5000, wanted(), 0..60)) {
      let folder = Folder::create();
      let reader = write_all(&lists, &folder);
      let mut found: BTreeMap<u32, Wanted> = BTreeMap::new();
      for block in 0..reader.blocks() {
        for group in reader.groups(block).unwrap() {
          let list = found.entry(group.id).or_default();
          list.left_out += group.left_out;
          list.blocks.extend(group.blocks);
          list.singles.extend(group.singles.iter().map(|single| (single.row, single.note)));
        }
      }
      let mut streamed: BTreeMap<u32, Wanted> = BTreeMap::new();
      for mention in reader.stream() {
        let Mention { entry, note, left_out } = mention.unwrap();
        let list = streamed.entry(entry.id()).or_default();
        list.left_out += left_out;
        if entry.is_single() {
          list.singles.push((entry.number(), note.unwrap()));
        } else {
          list.blocks.push(entry.number());
        }
      }
      prop_assert_eq!(&streamed, &found);
      for (id, wanted) in &lists {
        let found = found.remove(id).unwrap_or_default();
        prop_assert_eq!(found.left_out, wanted.left_out);
        prop_assert_eq!(&found.blocks, &wanted.blocks);
        prop_assert_eq!(&found.singles, &wanted.singles);
        prop_assert_eq!(reader.left_out(*id).unwrap(), wanted.left_out);
      }
      prop_assert!(found.is_empty());
    }

    #[test]
    fn walking_back_meets_every_entry_once(
      lists in prop::collection::btree_map(0u32..90, wanted(), 1..40),
      from in 0..ROWS,
    ) {
      let folder = Folder::create();
      let reader = write_all(&lists, &folder);
      for id in 0..91 {
        let wanted = lists.get(&id).cloned().unwrap_or_default();
        let mut end = Entry::single(id, from);
        let mut rows = Vec::new();
        loop {
          let group = reader.before(end).unwrap();
          let Some(first) = group.singles.first() else { break };
          end = Entry::single(id, first.row);
          rows.splice(0..0, group.singles.iter().map(|single| (single.row, single.note)));
        }
        let below: Vec<_> = wanted.singles.iter().copied().filter(|(row, _)| *row < from).collect();
        prop_assert_eq!(rows, below);

        let mut end = Entry::block(id, ROW_BLOCKS);
        let mut blocks = Vec::new();
        loop {
          let group = reader.before(end).unwrap();
          prop_assert!(group.singles.is_empty());
          let Some(first) = group.blocks.first() else { break };
          end = Entry::block(id, *first);
          blocks.splice(0..0, group.blocks);
        }
        prop_assert_eq!(blocks, wanted.blocks);
      }
    }

    #[test]
    fn a_list_is_found_where_it_begins(
      lists in prop::collection::btree_map(0u32..90, wanted(), 0..40),
    ) {
      let folder = Folder::create();
      let reader = write_all(&lists, &folder);
      for id in 0..91 {
        let wanted = lists.get(&id).cloned().unwrap_or_default();
        let single = wanted.singles.first().map(|(row, _)| *row);
        let first = [wanted.blocks.first().copied(), single];
        prop_assert_eq!(reader.first(id).unwrap(), first, "{}", id);
      }
    }
  }

  #[test]
  fn a_row_outside_the_segment_is_an_error() {
    let mention = Mention {
      entry: Entry::single(3, 10),
      note: None,
      left_out: 0,
    };
    let mentions = || [Ok(mention)].into_iter();
    let folder = Folder::create();
    assert!(write(folder.path(), Part::Accounts, 0, 11, mentions).is_ok());
    assert!(write(folder.path(), Part::Accounts, 0, 10, mentions).is_err());
  }
}
