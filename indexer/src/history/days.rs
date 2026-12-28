use std::path::Path;

use crate::error::{Error, Result};
use crate::history::blocks::{BlockReader, BlockWriter, Part};
use crate::history::coder::{AMOUNT_MODELS, Coder, Decoder, Encoder, NUMBER_MODELS, Odds, Survey};
use crate::history::file::Seal;
use crate::history::flows::{Flow, FlowSums};
use crate::history::packed::{Packer, Unpacker};
use crate::history::stream::{Items, for_blocks};
use crate::history::sums::{NetworkSums, OPERATIONS, PairSums, Tally, TokenSums, Total};

pub const LINES_PER_BLOCK: usize = 256;

/// The sums of a segment with ids in place of names. Each list is sorted by
/// its key, so the days of one token stand together.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct DaySums {
  pub network: Vec<(u32, NetworkSums)>,
  pub tokens: Vec<(TokenDay, TokenSums)>,
  pub flows: Vec<(FlowDay, Flow)>,
  pub pairs: Vec<(PairDay, PairSums)>,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct TokenDay {
  pub token: u32,
  pub day: u32,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct FlowDay {
  pub address: u32,
  pub token: u32,
  pub day: u32,
}

/// The token with the larger id comes first. It is the younger one, so the
/// markets of a new token stand together.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct PairDay {
  pub token: u32,
  pub against: u32,
  pub day: u32,
}

/// One kind of line in the file.
pub trait Line: Clone + Default {
  const SECTION: u64;
  const MODELS: usize;

  fn section(reader: &DaysReader) -> &Section;

  /// What a reader searches for: at most 62 bits.
  fn key(&self) -> Option<u64>;

  fn day(&self) -> u32;

  /// Lines are sorted by this, and no two of them have the same.
  fn place(&self) -> (Option<u64>, u32) {
    (self.key(), self.day())
  }

  /// Adds what another segment says about the same key and day.
  fn merge(&mut self, other: &Self);

  /// Both directions: writes `self`, or reads one and ignores it. No line of
  /// the section has a day before the first one.
  fn code(&self, coder: &mut impl Coder, first_day: u32, before: &Self) -> Option<Self>;
}

const SECTION_BITS: u32 = 2;
const ID_BITS: u32 = 31;

fn joined(first: u32, second: u32) -> Option<u64> {
  if first >> ID_BITS != 0 || second >> ID_BITS != 0 {
    return None;
  }
  Some((u64::from(first) << ID_BITS) | u64::from(second))
}

// keys are sorted by several numbers; a later one starts again at its lowest
// value when an earlier one moves on
fn code_key<const N: usize>(
  coder: &mut impl Coder,
  lowest: [u32; N],
  before: [u32; N],
  key: [u32; N],
) -> Option<[u32; N]> {
  let mut out = [0; N];
  let mut same = true;
  let fields = lowest.into_iter().zip(before).zip(key).zip(&mut out);
  for (place, (((lowest, before), value), out)) in fields.enumerate() {
    let before = if same { before.max(lowest) } else { lowest };
    let context = place.wrapping_mul(2).wrapping_add(usize::from(same));
    let models = context.wrapping_mul(NUMBER_MODELS);
    let gap = coder.number(models, value.wrapping_sub(before).into());
    *out = before.checked_add(u32::try_from(gap).ok()?)?;
    same &= gap == 0;
  }
  Some(out)
}

const EXACT: usize = 0;
const TOTAL: usize = 1;
const TOTAL_MODELS: usize = TOTAL + AMOUNT_MODELS;

fn code_total(coder: &mut impl Coder, models: usize, total: Total) -> Option<Total> {
  let mut out = Total::default();
  if coder.bit(models.wrapping_add(EXACT), total.fitting().is_none()) {
    // too large for an amount, but still exact, so a day in two segments adds up
    let high = coder.wide(u128::from_le_bytes(total.high.to_le_bytes()));
    out.high = i128::from_le_bytes(high.to_le_bytes());
    out.low = coder.raw(64, total.low);
  } else {
    let amount = total.fitting().unwrap_or(0);
    out.add(coder.amount(models.wrapping_add(TOTAL), amount)?);
  }
  Some(out)
}

const TALLY_MODELS: usize = NUMBER_MODELS + TOTAL_MODELS;

// each field of a key has other models when the ones before it are the same
const KEY_FIELD_MODELS: usize = 2 * NUMBER_MODELS;

const NETWORK_COUNTS: usize = KEY_FIELD_MODELS + TOTAL_MODELS;

const LINES_ADDED: usize = 2 * KEY_FIELD_MODELS;
const LINES_REMOVED: usize = LINES_ADDED + NUMBER_MODELS;
const TOKEN_TALLIES: usize = LINES_REMOVED + NUMBER_MODELS;

const RECEIVED: usize = 3 * KEY_FIELD_MODELS;
const SENT: usize = RECEIVED + TALLY_MODELS;
const FEES: usize = SENT + TALLY_MODELS;
const PASSED_ON: usize = FEES + TALLY_MODELS;

const PAIR_TRADES: usize = 3 * KEY_FIELD_MODELS;
const PAIR_AMOUNTS: usize = PAIR_TRADES + NUMBER_MODELS;

fn code_tally(coder: &mut impl Coder, models: usize, tally: &Tally) -> Option<Tally> {
  let count = coder.number(models, tally.count);
  let total = if count == 0 {
    Total::default()
  } else {
    code_total(coder, models.wrapping_add(NUMBER_MODELS), tally.total)?
  };
  Some(Tally { count, total })
}

// many send on what they receive before the day is over
fn code_sent(coder: &mut impl Coder, sent: &Tally, received: &Tally) -> Option<Tally> {
  let count = coder.number(SENT, sent.count);
  let total = if count == 0 {
    Total::default()
  } else if received.count > 0 && coder.bit(PASSED_ON, sent.total == received.total) {
    received.total
  } else {
    code_total(coder, SENT + NUMBER_MODELS, sent.total)?
  };
  Some(Tally { count, total })
}

impl Line for (u32, NetworkSums) {
  const SECTION: u64 = 0;
  const MODELS: usize = NETWORK_COUNTS + 2 * (2 + OPERATIONS.len()) * NUMBER_MODELS;

  fn section(reader: &DaysReader) -> &Section {
    &reader.network
  }

  fn key(&self) -> Option<u64> {
    joined(0, self.0)
  }

  fn day(&self) -> u32 {
    self.0
  }

  fn merge(&mut self, other: &Self) {
    self.1.merge(&other.1);
  }

  fn code(&self, coder: &mut impl Coder, first_day: u32, before: &Self) -> Option<Self> {
    let (day, sums) = self;
    let [day] = code_key(coder, [first_day], [before.0], [*day])?;
    let mut out = NetworkSums {
      fees: code_total(coder, KEY_FIELD_MODELS, sums.fees)?,
      ..NetworkSums::default()
    };
    let accounts = [sums.accounts_created, sums.accounts_removed];
    let mut accounts_out = [0; 2];
    let counts = sums.transactions.iter();
    let counts = counts
      .chain(&accounts)
      .chain(sums.operations.iter().flatten());
    let slots = out.transactions.iter_mut().chain(&mut accounts_out);
    let slots = slots.chain(out.operations.iter_mut().flatten());
    let mut models = NETWORK_COUNTS;
    for (count, slot) in counts.zip(slots) {
      *slot = coder.number(models, *count);
      models = models.wrapping_add(NUMBER_MODELS);
    }
    [out.accounts_created, out.accounts_removed] = accounts_out;
    Some((day, out))
  }
}

impl Line for (TokenDay, TokenSums) {
  const SECTION: u64 = 1;
  const MODELS: usize = TOKEN_TALLIES + 5 * TALLY_MODELS;

  fn section(reader: &DaysReader) -> &Section {
    &reader.tokens
  }

  fn key(&self) -> Option<u64> {
    joined(self.0.token, self.0.day)
  }

  fn day(&self) -> u32 {
    self.0.day
  }

  fn merge(&mut self, other: &Self) {
    self.1.merge(&other.1);
  }

  fn code(&self, coder: &mut impl Coder, first_day: u32, before: &Self) -> Option<Self> {
    let ((key, sums), (before, _)) = (self, before);
    let before = [before.token, before.day];
    let key = [key.token, key.day];
    let [token, day] = code_key(coder, [0, first_day], before, key)?;
    let mut out = TokenSums {
      trust_lines_added: coder.number(LINES_ADDED, sums.trust_lines_added),
      trust_lines_removed: coder.number(LINES_REMOVED, sums.trust_lines_removed),
      ..TokenSums::default()
    };
    let mut models = TOKEN_TALLIES;
    for (tally, slot) in sums.tallies().into_iter().zip(out.tallies_mut()) {
      *slot = code_tally(coder, models, tally)?;
      models = models.wrapping_add(TALLY_MODELS);
    }
    Some((TokenDay { token, day }, out))
  }
}

impl Line for (FlowDay, Flow) {
  const SECTION: u64 = 2;
  const MODELS: usize = PASSED_ON + 1;

  fn section(reader: &DaysReader) -> &Section {
    &reader.flows
  }

  fn key(&self) -> Option<u64> {
    joined(self.0.address, self.0.token)
  }

  fn day(&self) -> u32 {
    self.0.day
  }

  fn merge(&mut self, other: &Self) {
    self.1.merge(&other.1);
  }

  fn code(&self, coder: &mut impl Coder, first_day: u32, before: &Self) -> Option<Self> {
    let ((key, flow), (before, _)) = (self, before);
    let before = [before.address, before.token, before.day];
    let key = [key.address, key.token, key.day];
    let [address, token, day] = code_key(coder, [0, 0, first_day], before, key)?;
    let sums = flow.sums();
    let received = code_tally(coder, RECEIVED, &sums.received)?;
    let out = FlowSums {
      received,
      sent: code_sent(coder, &sums.sent, &received)?,
      fees: code_tally(coder, FEES, &sums.fees)?,
    };
    let key = FlowDay {
      address,
      token,
      day,
    };
    Some((key, out.into()))
  }
}

impl Line for (PairDay, PairSums) {
  const SECTION: u64 = 3;
  const MODELS: usize = PAIR_AMOUNTS + 2 * TOTAL_MODELS;

  fn section(reader: &DaysReader) -> &Section {
    &reader.pairs
  }

  fn key(&self) -> Option<u64> {
    joined(self.0.token, self.0.against)
  }

  fn day(&self) -> u32 {
    self.0.day
  }

  fn merge(&mut self, other: &Self) {
    self.1.merge(&other.1);
  }

  fn code(&self, coder: &mut impl Coder, first_day: u32, before: &Self) -> Option<Self> {
    let ((key, sums), (before, _)) = (self, before);
    let before = [before.token, before.against, before.day];
    let key = [key.token, key.against, key.day];
    let [token, against, day] = code_key(coder, [0, 0, first_day], before, key)?;
    let trades = coder.number(PAIR_TRADES, sums.trades);
    let [first, second] = sums.amounts;
    let amounts = [
      code_total(coder, PAIR_AMOUNTS, first)?,
      code_total(coder, PAIR_AMOUNTS + TOTAL_MODELS, second)?,
    ];
    Some((
      PairDay {
        token,
        against,
        day,
      },
      PairSums { trades, amounts },
    ))
  }
}

fn code_lines<L: Line>(coder: &mut impl Coder, first_day: u32, lines: &[L]) -> Option<Vec<L>> {
  let mut before = L::default();
  let mut out = Vec::with_capacity(lines.len());
  for line in lines {
    before = line.code(coder, first_day, &before)?;
    out.push(before.clone());
  }
  Some(out)
}

pub fn write(folder: &Path, first_ledger: u32, sums: &DaySums) -> Result<Seal> {
  let mut out = DaysWriter::create(folder, first_ledger)?;
  write_section(&mut out, &sums.network)?;
  write_section(&mut out, &sums.tokens)?;
  write_section(&mut out, &sums.flows)?;
  write_section(&mut out, &sums.pairs)?;
  out.finish()
}

fn write_section<L: Line>(out: &mut DaysWriter, lines: &[L]) -> Result<()> {
  let first_day = lines.iter().map(L::day).min().unwrap_or(0);
  out.section(first_day, || lines.iter().cloned().map(Ok))
}

/// Writes the four kinds of lines, one after the other in the order of their
/// sections.
pub struct DaysWriter {
  blocks: BlockWriter,
  head: Packer,
}

impl DaysWriter {
  pub fn create(folder: &Path, first_ledger: u32) -> Result<Self> {
    Ok(Self {
      blocks: BlockWriter::create(folder, Part::Days, first_ledger)?,
      head: Packer::default(),
    })
  }

  /// `lines` is asked for them twice, because the odds are needed before the
  /// first one is written. No line has a day before `first_day`, and one has
  /// that day.
  pub fn section<L: Line, I: Iterator<Item = Result<L>>>(
    &mut self,
    first_day: u32,
    lines: impl Fn() -> I,
  ) -> Result<()> {
    let mut survey = Survey::new(L::MODELS);
    let mut count = 0usize;
    for_blocks(lines(), LINES_PER_BLOCK, |_, block| {
      count = count.saturating_add(block.len());
      code_lines(&mut survey, first_day, block);
      Ok(())
    })?;
    let odds = survey.odds();
    for_blocks(lines(), LINES_PER_BLOCK, |_, block| {
      let key = block.first().and_then(L::key);
      let key = key.ok_or_else(|| Error::Unexpected("a sum has a key too large".to_owned()))?;
      let mut encoder = Encoder::new(&odds);
      code_lines(&mut encoder, first_day, block);
      self
        .blocks
        .push(section_start::<L>() | key, &encoder.finish())
    })?;
    self.head.number(u64::try_from(count).unwrap_or(u64::MAX));
    self.head.number(first_day);
    self.head.bytes(&odds.pack());
    Ok(())
  }

  pub fn finish(self) -> Result<Seal> {
    self.blocks.finish(&self.head.0)
  }
}

fn section_start<L: Line>() -> u64 {
  L::SECTION << (64 - SECTION_BITS)
}

#[derive(Debug)]
pub struct DaysReader {
  blocks: BlockReader,
  network: Section,
  tokens: Section,
  flows: Section,
  pairs: Section,
}

/// Where to find one kind of line, and how to read it.
#[derive(Debug)]
pub struct Section {
  lines: usize,
  first_day: u32,
  odds: Odds,
}

impl Section {
  fn blocks(&self) -> usize {
    self.lines.div_ceil(LINES_PER_BLOCK)
  }
}

impl DaysReader {
  pub fn open(folder: &Path, first_ledger: u32) -> Result<Self> {
    let blocks = BlockReader::open(folder, Part::Days, first_ledger)?;
    let mut head = Unpacker(blocks.head());
    let mut section = |models| {
      Some(Section {
        lines: head.number()?,
        first_day: head.number()?,
        odds: Odds::unpack(models, head.bytes()?),
      })
    };
    let sections = (
      section(<(u32, NetworkSums)>::MODELS),
      section(<(TokenDay, TokenSums)>::MODELS),
      section(<(FlowDay, Flow)>::MODELS),
      section(<(PairDay, PairSums)>::MODELS),
    );
    let (Some(network), Some(tokens), Some(flows), Some(pairs)) = sections else {
      return Err(blocks.damaged("has an unknown head"));
    };
    Ok(Self {
      blocks,
      network,
      tokens,
      flows,
      pairs,
    })
  }

  /// All lines of one kind in order.
  pub fn stream<L: Line>(&self) -> impl Iterator<Item = Result<L>> {
    let section = L::section(self);
    Items::new(section.blocks(), |block| self.block(section, block))
  }

  /// None when there is no line of this kind.
  pub fn first_day<L: Line>(&self) -> Option<u32> {
    let section = L::section(self);
    (section.lines > 0).then_some(section.first_day)
  }

  /// The sums of the network by day.
  pub fn network(&self) -> Result<Vec<(u32, NetworkSums)>> {
    self.lines(&self.network, 0, u64::MAX)
  }

  pub fn tokens(&self) -> Result<Vec<(TokenDay, TokenSums)>> {
    self.lines(&self.tokens, 0, u64::MAX)
  }

  pub fn pairs(&self) -> Result<Vec<(PairDay, PairSums)>> {
    self.lines(&self.pairs, 0, u64::MAX)
  }

  /// How many blocks hold flows. There are far more of them than other sums.
  pub fn flow_blocks(&self) -> usize {
    self.flows.blocks()
  }

  pub fn flow_block(&self, block: usize) -> Result<Vec<(FlowDay, Flow)>> {
    self.block(&self.flows, block)
  }

  /// How many flows there are, and how many bytes they take.
  pub fn flow_size(&self) -> (u64, u64) {
    let first = self.first_block::<(FlowDay, Flow)>();
    let end = first.saturating_add(self.flow_blocks());
    let lines = u64::try_from(self.flows.lines).unwrap_or(u64::MAX);
    (lines, self.blocks.bytes(first..end))
  }

  /// The days of one token.
  pub fn token(&self, token: u32) -> Result<Vec<(TokenDay, TokenSums)>> {
    let days = joined(token, 0).zip(joined(token, LAST_ID));
    days.map_or(Ok(Vec::new()), |(first, last)| {
      self.lines(&self.tokens, first, last)
    })
  }

  /// The tokens and days of one account, contract or pool.
  pub fn flows(&self, address: u32) -> Result<Vec<(FlowDay, Flow)>> {
    let tokens = joined(address, 0).zip(joined(address, LAST_ID));
    tokens.map_or(Ok(Vec::new()), |(first, last)| {
      self.lines(&self.flows, first, last)
    })
  }

  /// The days on which two tokens were traded for each other.
  pub fn pair(&self, one: u32, other: u32) -> Result<Vec<(PairDay, PairSums)>> {
    let key = joined(one.max(other), one.min(other));
    key.map_or(Ok(Vec::new()), |key| self.lines(&self.pairs, key, key))
  }

  fn first_block<L: Line>(&self) -> usize {
    self.blocks.blocks_below(section_start::<L>())
  }

  // blocks are counted from the start of the section
  fn block<L: Line>(&self, section: &Section, block: usize) -> Result<Vec<L>> {
    let before = block.saturating_mul(LINES_PER_BLOCK);
    let lines = section.lines.saturating_sub(before).min(LINES_PER_BLOCK);
    let place = self.first_block::<L>().saturating_add(block);
    let bytes = self.blocks.read(place)?;
    let mut decoder = Decoder::new(&section.odds, &bytes);
    code_lines(&mut decoder, section.first_day, &vec![L::default(); lines])
      .ok_or_else(|| self.blocks.damaged("holds sums that cannot be"))
  }

  // the lines with a key from `first` to `last`
  fn lines<L: Line>(&self, section: &Section, first: u64, last: u64) -> Result<Vec<L>> {
    let start = section_start::<L>();
    let first_block = self.first_block::<L>();
    let below = self.blocks.blocks_below(start | first);
    let mut block = below.saturating_sub(1).saturating_sub(first_block);
    let mut out = Vec::new();
    while block < section.blocks()
      && self
        .blocks
        .key(first_block.saturating_add(block))
        .is_some_and(|key| key ^ start <= last)
    {
      let wanted = |line: &L| L::key(line).is_some_and(|key| (first..=last).contains(&key));
      out.extend(self.block(section, block)?.into_iter().filter(wanted));
      block = block.saturating_add(1);
    }
    Ok(out)
  }
}

const LAST_ID: u32 = (1 << ID_BITS) - 1;

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::sample::{flow_sums, tally};
  use proptest::prelude::*;

  prop_compose! {
    fn network()(counts in prop::collection::vec(any::<u64>(), 58), fees in tally()) -> NetworkSums {
      let mut sums = NetworkSums { fees: fees.total, ..NetworkSums::default() };
      sums.transactions.copy_from_slice(&counts[..2]);
      sums.accounts_created = counts[2];
      sums.accounts_removed = counts[3];
      sums.operations.as_flattened_mut().copy_from_slice(&counts[4..]);
      sums
    }
  }

  prop_compose! {
    fn token()(tallies in prop::array::uniform5(tally()), lines in any::<[u16; 2]>()) -> TokenSums {
      let mut sums = TokenSums::default();
      for (slot, tally) in sums.tallies_mut().into_iter().zip(tallies) {
        *slot = tally;
      }
      [sums.trust_lines_added, sums.trust_lines_removed] = lines.map(u64::from);
      sums
    }
  }

  prop_compose! {
    fn pair()(first in tally(), second in tally()) -> PairSums {
      PairSums { trades: first.count, amounts: [first.total, second.total] }
    }
  }

  prop_compose! {
    fn sums()(
      start in 0u32..30_000,
      network in prop::collection::btree_map(0u32..5, network(), 0..5),
      tokens in prop::collection::btree_map((0u32..9, 0u32..90), token(), 0..600),
      flows in prop::collection::btree_map((0u32..5, 0u32..9, 0u32..30), flow_sums(), 0..600),
      pairs in prop::collection::btree_map((0u32..9, 0u32..9, 0u32..30), pair(), 0..600),
    ) -> DaySums {
      let day = |day| start + day;
      let network = network.into_iter().map(|(number, sums)| (day(number), sums));
      let tokens = tokens.into_iter().map(|((token, number), sums)| (TokenDay { token, day: day(number) }, sums));
      let flows = flows.into_iter().map(|((address, token, number), sums)| (FlowDay { address, token, day: day(number) }, sums.into()));
      let pairs = pairs.into_iter().filter(|((token, against, _), _)| token >= against);
      let pairs = pairs.map(|((token, against, number), sums)| (PairDay { token, against, day: day(number) }, sums));
      DaySums {
        network: network.collect(),
        tokens: tokens.collect(),
        flows: flows.collect(),
        pairs: pairs.collect(),
      }
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(30))]
    #[test]
    fn sums_come_back_whole_and_one_by_one(sums in sums()) {
      let folder = Folder::create();
      write(folder.path(), 64_000, &sums).unwrap();
      let reader = DaysReader::open(folder.path(), 64_000).unwrap();
      let flows = (0..reader.flow_blocks()).flat_map(|block| reader.flow_block(block).unwrap());
      let all = DaySums {
        network: reader.network().unwrap(),
        tokens: reader.tokens().unwrap(),
        flows: flows.collect(),
        pairs: reader.pairs().unwrap(),
      };
      prop_assert_eq!(&all, &sums);
      let streamed = DaySums {
        network: reader.stream().map(Result::unwrap).collect(),
        tokens: reader.stream().map(Result::unwrap).collect(),
        flows: reader.stream().map(Result::unwrap).collect(),
        pairs: reader.stream().map(Result::unwrap).collect(),
      };
      prop_assert_eq!(&streamed, &sums);
      let first_day = sums.tokens.iter().map(|(key, _)| key.day).min();
      prop_assert_eq!(reader.first_day::<(TokenDay, TokenSums)>(), first_day);
      for token in 0..10 {
        let wanted: Vec<_> = sums.tokens.iter().filter(|(key, _)| key.token == token).cloned().collect();
        prop_assert_eq!(reader.token(token).unwrap(), wanted);
      }
      for address in 0..6 {
        let wanted: Vec<_> = sums.flows.iter().filter(|(key, _)| key.address == address).cloned().collect();
        prop_assert_eq!(reader.flows(address).unwrap(), wanted);
      }
      for (one, other) in (0..10).flat_map(|one| (0..10).map(move |other| (one, other))) {
        let of_both = |key: &PairDay| [(one, other), (other, one)].contains(&(key.token, key.against));
        let wanted: Vec<_> = sums.pairs.iter().filter(|(key, _)| of_both(key)).cloned().collect();
        prop_assert_eq!(reader.pair(one, other).unwrap(), wanted);
      }
    }
  }

  #[test]
  fn an_id_beyond_the_key_is_an_error() {
    let day = |token| (TokenDay { token, day: 1 }, TokenSums::default());
    let sums = |token| DaySums {
      tokens: vec![day(token)],
      ..DaySums::default()
    };
    let folder = Folder::create();
    assert!(write(folder.path(), 0, &sums(LAST_ID)).is_ok());
    assert!(write(folder.path(), 0, &sums(LAST_ID + 1)).is_err());
  }
}
