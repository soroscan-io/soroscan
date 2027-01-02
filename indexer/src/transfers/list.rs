use std::path::Path;

use crate::error::{Error, Result};
use crate::history::blocks::{BlockReader, BlockWriter, Layout};
use crate::history::file::{Seal, length};
use crate::history::stream::{Items, for_blocks};
use crate::transfers::numbers::{Numbers, folded, put, unfolded};
use crate::transfers::transfer::{Moment, Way};

pub const LINES_PER_BLOCK: usize = 4096;
const LEVEL: i32 = 9;
// a line takes at most 10 bytes in most columns and 19 for its amount
const MAX_BLOCK_BYTES: usize = LINES_PER_BLOCK * 130;
const MAX_MEMBER_BYTES: usize = 1 << 29;

/// A transfer seen from one of its two sides. Addresses have numbers from 1
/// on, and 0 is nobody.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Line {
  pub party: u32,
  pub moment: Moment,
  pub other: u32,
  pub token: u32,
  pub way: Way,
  pub amount: i128,
  /// What it was on the other side, if it was traded on the way.
  pub traded: Option<Traded>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Traded {
  pub token: u32,
  pub amount: i128,
}

impl Line {
  pub fn key(&self) -> (u32, Moment) {
    (self.party, self.moment)
  }

  fn block_key(&self) -> u64 {
    block_key(self.party, self.moment.ledger)
  }
}

fn block_key(party: u32, ledger: u32) -> u64 {
  (u64::from(party) << 32) | u64::from(ledger)
}

/// Which side of its transfers a list is sorted by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Side {
  Sent,
  Received,
}

impl Side {
  pub const BOTH: [Self; 2] = [Self::Sent, Self::Received];
}

impl Layout for Side {
  fn name(self) -> &'static str {
    match self {
      Self::Sent => "sent",
      Self::Received => "received",
    }
  }

  fn version(self) -> u16 {
    2
  }
}

const COLUMNS: usize = 11;

fn encode(lines: &[Line]) -> Vec<u8> {
  let mut columns: [Vec<u8>; COLUMNS] = Default::default();
  let mut before = lines
    .first()
    .map_or((0, 0), |line| (line.party, line.moment.ledger));
  for line in lines {
    let (party, mut ledger) = before;
    if line.party != party {
      ledger = 0;
    }
    let moment = line.moment;
    let numbers = [
      line.party.wrapping_sub(party),
      moment.ledger.wrapping_sub(ledger),
      moment.place,
      moment.operation,
      moment.event,
      line.other,
      line.token,
      line.way.code().into(),
    ];
    let numbers = numbers.into_iter().map(u128::from);
    let traded = line.traded.map_or(0, |traded| u128::from(traded.token) + 1);
    let numbers = numbers.chain([folded(line.amount), traded]);
    for (column, number) in columns.iter_mut().zip(numbers) {
      put(column, number);
    }
    // the last column has a number only for what was traded
    if let (Some(traded), [.., column]) = (line.traded, &mut columns) {
      put(column, folded(traded.amount));
    }
    before = (line.party, moment.ledger);
  }
  let mut out = Vec::new();
  put(&mut out, u128::try_from(lines.len()).unwrap_or(0));
  for column in &columns {
    put(&mut out, u128::try_from(column.len()).unwrap_or(0));
  }
  out.extend(columns.iter().flatten());
  out
}

// None when the bytes are not what `encode` makes
fn decode(bytes: &[u8], key: u64) -> Option<Vec<Line>> {
  let mut all = Numbers(bytes);
  let count = usize::try_from(all.small()?).ok()?;
  let mut lengths = [0usize; COLUMNS];
  for length in &mut lengths {
    *length = usize::try_from(all.small()?).ok()?;
  }
  let mut columns = lengths.map(|length| all.split(length));
  let [
    Some(parties),
    Some(ledgers),
    Some(places),
    Some(operations),
    Some(events),
    Some(others),
    Some(tokens),
    Some(ways),
    Some(amounts),
    Some(traded_tokens),
    Some(traded_amounts),
  ] = &mut columns
  else {
    return None;
  };
  let mut party = u32::try_from(key >> 32).ok()?;
  let mut ledger = u32::try_from(key & u64::from(u32::MAX)).ok()?;
  let mut lines = Vec::with_capacity(count.min(LINES_PER_BLOCK));
  for _ in 0..count {
    let step = parties.small()?;
    if step > 0 {
      party = party.checked_add(step)?;
      ledger = 0;
    }
    ledger = ledger.checked_add(ledgers.small()?)?;
    lines.push(Line {
      party,
      moment: Moment {
        ledger,
        place: places.small()?,
        operation: operations.small()?,
        event: events.small()?,
      },
      other: others.small()?,
      token: tokens.small()?,
      way: Way::from_code(u8::try_from(ways.small()?).ok()?)?,
      amount: unfolded(amounts.wide()?),
      traded: match traded_tokens.wide()?.checked_sub(1) {
        Some(token) => Some(Traded {
          token: u32::try_from(token).ok()?,
          amount: unfolded(traded_amounts.wide()?),
        }),
        None => None,
      },
    });
  }
  let is_used_up = columns.iter().flatten().all(|column| column.0.is_empty());
  (is_used_up && all.0.is_empty()).then_some(lines)
}

/// Writes lines that are sorted by their keys, no two of them equal.
pub fn write(
  folder: &Path,
  side: Side,
  first_ledger: u32,
  lines: impl Iterator<Item = Line>,
) -> Result<Seal> {
  let mut writer = BlockWriter::create(folder, side, first_ledger)?;
  let mut members = Members::default();
  let mut last = None;
  for_blocks(lines.map(Ok), LINES_PER_BLOCK, |_, block| {
    for line in block {
      if last
        .replace(line.key())
        .is_some_and(|last| last >= line.key())
      {
        let reason = format!("the {} transfers are not in order", side.name());
        return Err(Error::Unexpected(reason));
      }
      members.add(line.party);
    }
    let key = block.first().map_or(0, Line::block_key);
    let packed = zstd::bulk::compress(&encode(block), LEVEL).map_err(Error::Zstd)?;
    writer.push(key, &packed)
  })?;
  writer.finish(&members.pack()?)
}

/// One bit for each address that has a line in a list. Without it every list
/// would have to be searched for every address.
#[derive(Default)]
struct Members(Vec<u8>);

impl Members {
  // they come in order, so the bits only grow
  fn add(&mut self, party: u32) {
    let place = Self::byte_of(party);
    if place >= self.0.len() {
      self.0.resize(place.saturating_add(1), 0);
    }
    if let Some(byte) = self.0.get_mut(place) {
      *byte |= 1 << (party % 8);
    }
  }

  fn byte_of(party: u32) -> usize {
    usize::try_from(party / 8).unwrap_or(usize::MAX)
  }

  fn holds(&self, party: u32) -> bool {
    let byte = self.0.get(Self::byte_of(party)).copied().unwrap_or(0);
    (byte >> (party % 8)) & 1 == 1
  }

  fn pack(&self) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    put(&mut out, length(&self.0).into());
    out.extend(zstd::bulk::compress(&self.0, LEVEL).map_err(Error::Zstd)?);
    Ok(out)
  }

  fn unpack(bytes: &[u8]) -> Option<Self> {
    let mut numbers = Numbers(bytes);
    let size = usize::try_from(numbers.small()?).ok()?;
    let bits = zstd::bulk::decompress(numbers.0, size.min(MAX_MEMBER_BYTES)).ok()?;
    (bits.len() == size).then_some(Self(bits))
  }
}

/// Reads the lines of a side of one segment.
pub struct ListReader {
  blocks: BlockReader,
  members: Members,
}

impl ListReader {
  pub fn open(folder: &Path, side: Side, first_ledger: u32) -> Result<Self> {
    let mut blocks = BlockReader::open(folder, side, first_ledger)?;
    let members = Members::unpack(&blocks.take_head());
    let members = members.ok_or_else(|| blocks.damaged("has a head that cannot be read"))?;
    Ok(Self { blocks, members })
  }

  /// Every line of the list.
  pub fn lines(&self) -> impl Iterator<Item = Result<Line>> {
    Items::new(self.blocks.blocks(), |number| self.block(number))
  }

  fn block(&self, number: usize) -> Result<Vec<Line>> {
    let damaged = || self.blocks.damaged("has a block that cannot be read");
    let packed = self.blocks.read(number)?;
    let bytes = zstd::bulk::decompress(&packed, MAX_BLOCK_BYTES).map_err(|_| damaged())?;
    let key = self.blocks.key(number).ok_or_else(damaged)?;
    decode(&bytes, key).ok_or_else(damaged)
  }

  /// Adds the lines of an address after a moment, the oldest first, until
  /// there are `most` in `out`.
  pub fn after(&self, party: u32, after: Moment, most: usize, out: &mut Vec<Line>) -> Result<()> {
    if !self.members.holds(party) {
      return Ok(());
    }
    // the block before the first one with a larger key can hold the start too
    let first = self.blocks.blocks_below(block_key(party, after.ledger));
    for number in first.saturating_sub(1)..self.blocks.blocks() {
      let is_beyond = self
        .blocks
        .key(number)
        .is_none_or(|key| key >> 32 > party.into());
      if is_beyond || out.len() >= most {
        break;
      }
      let lines = self.block(number)?;
      let start = lines.partition_point(|line| line.key() <= (party, after));
      let wanted = lines
        .iter()
        .skip(start)
        .take_while(|line| line.party == party);
      out.extend(wanted.take(most.saturating_sub(out.len())));
    }
    Ok(())
  }

  /// Adds the lines of an address before a moment, the newest first, until
  /// there are `most` in `out`.
  pub fn before(&self, party: u32, before: Moment, most: usize, out: &mut Vec<Line>) -> Result<()> {
    if !self.members.holds(party) {
      return Ok(());
    }
    let key = block_key(party, before.ledger);
    let end = self.blocks.blocks_below(key.saturating_add(1));
    for number in (0..end).rev() {
      if out.len() >= most {
        break;
      }
      let lines = self.block(number)?;
      let end = lines.partition_point(|line| line.key() < (party, before));
      let wanted = lines
        .iter()
        .take(end)
        .rev()
        .take_while(|line| line.party == party);
      out.extend(wanted.take(most.saturating_sub(out.len())));
      if lines.first().is_none_or(|line| line.party < party) {
        break;
      }
    }
    Ok(())
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;

  prop_compose! {
    fn any_line()(
      party in prop_oneof![1..5u32, any::<u32>()],
      places: [u32; 4],
      other: u32,
      token: u32,
      way in 0..11u8,
      amount: i128,
      traded: Option<(u32, i128)>,
    ) -> Line {
      let [ledger, place, operation, event] = places;
      Line {
        party,
        moment: Moment { ledger, place, operation, event },
        other,
        token,
        way: Way::from_code(way).unwrap(),
        amount,
        traded: traded.map(|(token, amount)| Traded { token, amount }),
      }
    }
  }

  fn sorted(mut lines: Vec<Line>) -> Vec<Line> {
    lines.sort_by_key(Line::key);
    lines.dedup_by_key(|line| line.key());
    lines
  }

  proptest! {
    #[test]
    fn a_block_gives_back_its_lines(lines in prop::collection::vec(any_line(), 1..200)) {
      let lines = sorted(lines);
      let bytes = encode(&lines);
      prop_assert!(bytes.len() <= MAX_BLOCK_BYTES);
      prop_assert_eq!(decode(&bytes, lines[0].block_key()), Some(lines));
    }

    #[test]
    fn any_bytes_decode_without_a_panic(bytes: Vec<u8>, key: u64) {
      let _ = decode(&bytes, key);
      let _ = Members::unpack(&bytes);
    }

    #[test]
    fn a_block_that_ends_early_is_refused(lines in prop::collection::vec(any_line(), 1..20)) {
      let lines = sorted(lines);
      let bytes = encode(&lines);
      for end in 0..bytes.len() {
        prop_assert_eq!(decode(&bytes[..end], lines[0].block_key()), None);
      }
    }
  }

  #[test]
  fn lines_out_of_order_are_refused() {
    let line = |party| Line {
      party,
      moment: Moment::START,
      other: 1,
      token: 0,
      way: Way::Payment,
      amount: 1,
      traded: None,
    };
    for lines in [[line(2), line(1)], [line(1), line(1)]] {
      let folder = Folder::create();
      assert!(write(folder.path(), Side::Sent, 1, lines.into_iter()).is_err());
    }
  }
}
