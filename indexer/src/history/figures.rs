use std::ops::Range;
use std::path::Path;

use crate::error::{Error, Result};
use crate::history::blocks::{BlockReader, BlockWriter, Part};
use crate::history::coder::{Coder, Decoder, Encoder, NUMBER_MODELS, Odds, Survey};
use crate::history::file::Seal;
use crate::history::packed::{Packer, Unpacker};
use crate::history::stream::{Items, for_blocks};

const LEDGERS_PER_BLOCK: usize = 256;

// what a ledger costs when all its operations pay the usual fee
const BASE_FEE: i64 = 100;

/// What the index keeps of a ledger apart from its transactions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Figures {
  pub close_time: u64,
  pub successful: u32,
  pub failed: u32,
  /// How many of them came inside a fee bump.
  pub fee_bumps: u32,
  /// Of successful transactions, then of failed ones.
  pub operations: [u32; 2],
  /// Charged minus refunded.
  pub fees: i64,
  /// How many transactions have a row.
  pub rows: u32,
}

// a ledger resembles the one before it, so each count is written in view of
// how large it was there
const SIZES: usize = 34;
const CLOSE_TIME: usize = 0;
const FEES: usize = NUMBER_MODELS;
const COUNTS: usize = 2 * NUMBER_MODELS;
const MODELS: usize = COUNTS + 6 * SIZES * NUMBER_MODELS;

fn models_of(column: usize, before: u32) -> usize {
  let size = before
    .checked_ilog2()
    .map_or(0, |size| size.saturating_add(1));
  column
    .wrapping_mul(SIZES)
    .wrapping_add(usize::try_from(size).unwrap_or(0))
    .wrapping_mul(NUMBER_MODELS)
    .wrapping_add(COUNTS)
}

impl Figures {
  /// Both directions: writes `self`, or reads one and ignores it.
  fn code(&self, coder: &mut impl Coder, before: &Self) -> Option<Self> {
    let mut count = |column, value: u32, before: u32| {
      u32::try_from(coder.number(models_of(column, before), value.into())).ok()
    };
    let [successful, failed] = self.operations;
    let [successful_before, failed_before] = before.operations;
    let mut out = Self {
      successful: count(0, self.successful, before.successful)?,
      failed: count(1, self.failed, before.failed)?,
      fee_bumps: count(2, self.fee_bumps, before.fee_bumps)?,
      operations: [
        count(3, successful, successful_before)?,
        count(4, failed, failed_before)?,
      ],
      rows: count(5, self.rows, before.rows)?,
      ..Self::default()
    };
    let elapsed = self.close_time.wrapping_sub(before.close_time);
    let elapsed = coder.number(CLOSE_TIME, elapsed);
    out.close_time = before.close_time.wrapping_add(elapsed);
    let usual_fees = out
      .operations
      .iter()
      .map(|operations| i64::from(*operations).saturating_mul(BASE_FEE))
      .fold(0, i64::saturating_add);
    let above = coder.signed(FEES, self.fees.wrapping_sub(usual_fees));
    out.fees = usual_fees.wrapping_add(above);
    Some(out)
  }
}

fn code_block(coder: &mut impl Coder, start: Figures, ledgers: &[Figures]) -> Option<Vec<Figures>> {
  let mut before = start;
  let mut out = Vec::with_capacity(ledgers.len());
  for ledger in ledgers {
    before = ledger.code(coder, &before)?;
    out.push(before);
  }
  Some(out)
}

// a block starts from nothing but a time, which is its key
fn start(close_time: u64) -> Figures {
  Figures {
    close_time,
    ..Figures::default()
  }
}

/// Writes the figures of all ledgers of a segment in a row. `ledgers` is asked
/// for them twice, because the odds stand before them in the file.
pub fn write<I: Iterator<Item = Result<Figures>>>(
  folder: &Path,
  first_ledger: u32,
  ledgers: impl Fn() -> I,
) -> Result<Seal> {
  let start_of = |block: &[Figures]| start(block.first().map_or(0, |ledger| ledger.close_time));
  let mut survey = Survey::new(MODELS);
  let mut count = 0usize;
  for_blocks(ledgers(), LEDGERS_PER_BLOCK, |_, block| {
    count = count.saturating_add(block.len());
    code_block(&mut survey, start_of(block), block);
    Ok(())
  })?;
  let odds = survey.odds();
  let mut out = BlockWriter::create(folder, Part::Ledgers, first_ledger)?;
  for_blocks(ledgers(), LEDGERS_PER_BLOCK, |_, block| {
    let start = start_of(block);
    let mut encoder = Encoder::new(&odds);
    code_block(&mut encoder, start, block);
    out.push(start.close_time, &encoder.finish())
  })?;
  let mut head = Packer::default();
  head.number(u64::try_from(count).unwrap_or(u64::MAX));
  head.bytes(&odds.pack());
  out.finish(&head.0)
}

#[derive(Debug)]
pub struct FiguresReader {
  blocks: BlockReader,
  ledgers: usize,
  odds: Odds,
}

impl FiguresReader {
  pub fn open(folder: &Path, first_ledger: u32) -> Result<Self> {
    let blocks = BlockReader::open(folder, Part::Ledgers, first_ledger)?;
    let mut head = Unpacker(blocks.head());
    let (Some(ledgers), Some(odds)) = (head.number(), head.bytes()) else {
      return Err(blocks.damaged("has an unknown head"));
    };
    let odds = Odds::unpack(MODELS, odds);
    Ok(Self {
      blocks,
      ledgers,
      odds,
    })
  }

  pub fn all(self) -> Result<Vec<Figures>> {
    self.into_stream().collect()
  }

  /// Of the ledger that comes after so many others of its segment.
  pub fn after(&self, ledgers: u32) -> Result<Figures> {
    let place = usize::try_from(ledgers).unwrap_or(usize::MAX);
    let block = self.block(place / LEDGERS_PER_BLOCK)?;
    let found = block.get(place % LEDGERS_PER_BLOCK).copied();
    found.ok_or_else(|| self.too_short())
  }

  fn too_short(&self) -> Error {
    self
      .blocks
      .damaged("has fewer ledgers than the manifest says")
  }

  /// Whether the first ledger closed before this time.
  pub fn starts_before(&self, time: u64) -> bool {
    self.blocks.blocks_below(time) > 0
  }

  /// How many ledgers closed before this time.
  pub fn closed_before(&self, time: u64) -> Result<u32> {
    let Some(block) = self.blocks.blocks_below(time).checked_sub(1) else {
      return Ok(0);
    };
    let ledgers = self.block(block)?;
    let inside = ledgers.partition_point(|ledger| ledger.close_time < time);
    let before = block.saturating_mul(LEDGERS_PER_BLOCK);
    Ok(u32::try_from(before.saturating_add(inside)).unwrap_or(u32::MAX))
  }

  /// When these ledgers closed. They are counted from the first of the segment.
  pub fn close_times(&self, ledgers: Range<u32>) -> Result<Vec<u64>> {
    let place = |ledger| usize::try_from(ledger).unwrap_or(usize::MAX);
    let (start, end) = (place(ledgers.start), place(ledgers.end));
    let block = start / LEDGERS_PER_BLOCK;
    let blocks = end.div_ceil(LEDGERS_PER_BLOCK).saturating_sub(block);
    let read = block.saturating_mul(LEDGERS_PER_BLOCK);
    let times = Items::new(blocks, |next| self.block(block.saturating_add(next)))
      .skip(start.saturating_sub(read))
      .take(ledgers.len())
      .map(|figures| Ok(figures?.close_time));
    let times = times.collect::<Result<Vec<u64>>>()?;
    if times.len() < ledgers.len() {
      return Err(self.too_short());
    }
    Ok(times)
  }

  /// The figures of all ledgers in order.
  pub fn into_stream(self) -> impl Iterator<Item = Result<Figures>> {
    Items::new(self.blocks.blocks(), move |block| self.block(block))
  }

  fn block(&self, block: usize) -> Result<Vec<Figures>> {
    let before = block.saturating_mul(LEDGERS_PER_BLOCK);
    let ledgers = self.ledgers.saturating_sub(before).min(LEDGERS_PER_BLOCK);
    let bytes = self.blocks.read(block)?;
    let start = start(self.blocks.key(block).unwrap_or(0));
    let blank = vec![Figures::default(); ledgers];
    code_block(&mut Decoder::new(&self.odds, &bytes), start, &blank)
      .ok_or_else(|| self.blocks.damaged("holds figures that cannot be"))
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;

  prop_compose! {
    fn figures()(
      elapsed in 0u64..100,
      counts in prop::array::uniform6(prop_oneof![0u32..5, any::<u32>()]),
      fees in prop_oneof![0i64..100_000, any::<i64>()],
    ) -> Figures {
      let [successful, failed, fee_bumps, one, other, rows] = counts;
      Figures { close_time: elapsed, successful, failed, fee_bumps, operations: [one, other], fees, rows }
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(40))]
    #[test]
    fn figures_come_back(mut ledgers in prop::collection::vec(figures(), 0..700)) {
      let mut time = 1_443_571_200;
      for ledger in &mut ledgers {
        time = u64::saturating_add(time, ledger.close_time);
        ledger.close_time = time;
      }
      let folder = Folder::create();
      write(folder.path(), 64_000, || ledgers.iter().copied().map(Ok)).unwrap();
      let reader = FiguresReader::open(folder.path(), 64_000).unwrap();
      for (place, ledger) in (0..).zip(&ledgers).step_by(37) {
        prop_assert_eq!(&reader.after(place).unwrap(), ledger);
      }
      prop_assert!(reader.after(u32::try_from(ledgers.len()).unwrap()).is_err());
      let last = ledgers.last().map_or(0, |ledger| ledger.close_time);
      let times = ledgers.iter().step_by(23).map(|ledger| ledger.close_time);
      for start in (0..ledgers.len()).step_by(191) {
        let end = start.saturating_mul(3).min(ledgers.len());
        let wanted = ledgers.get(start..end).unwrap().iter().map(|ledger| ledger.close_time);
        let range = u32::try_from(start).unwrap()..u32::try_from(end).unwrap();
        prop_assert_eq!(reader.close_times(range).unwrap(), Vec::from_iter(wanted));
      }
      let count = u32::try_from(ledgers.len()).unwrap();
      prop_assert!(reader.close_times(0..count.saturating_add(1)).is_err());
      for time in times.chain([0, last]).flat_map(|time| [time, time.saturating_add(1)]) {
        let before = ledgers.iter().filter(|ledger| ledger.close_time < time).count();
        prop_assert_eq!(reader.closed_before(time).unwrap(), u32::try_from(before).unwrap());
        prop_assert_eq!(reader.starts_before(time), before > 0);
      }
      prop_assert_eq!(reader.all().unwrap(), ledgers);
    }
  }
}
