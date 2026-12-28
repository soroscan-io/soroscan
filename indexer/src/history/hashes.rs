use std::path::Path;

use crate::error::{Error, Result};
use crate::history::blocks::{BlockReader, BlockWriter, Part};
use crate::history::coder::{Coder, Decoder, Encoder, Odds};
use crate::history::file::Seal;
use crate::history::packed::{Packer, Unpacker};
use crate::history::stream::{Items, for_blocks};

pub const HASHES_PER_BLOCK: usize = 1024;

// Among 12 billion hashes about one lookup in six also meets a ledger that
// does not hold the transaction. One bit less saves 1.5 GB and doubles that.
const SHORT_BITS: u32 = 36;
const LEDGER_BITS: u32 = 64 - SHORT_BITS;

/// The start of a hash and the ledger that holds it, counted from the first
/// one of the segment. Sorts by hash.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct HashEntry(u64);

impl HashEntry {
  pub fn new(hash: &[u8; 32], ledger: u32) -> Self {
    let start = hash.first_chunk().copied().unwrap_or_default();
    Self::from_parts(u64::from_be_bytes(start) >> LEDGER_BITS, ledger)
  }

  fn from_parts(short: u64, ledger: u32) -> Self {
    Self((short << LEDGER_BITS) | u64::from(ledger))
  }

  fn short(self) -> u64 {
    self.0 >> LEDGER_BITS
  }

  /// Counted from the first ledger of the segment.
  pub fn ledger(self) -> u32 {
    u32::try_from(self.0 & ((1 << LEDGER_BITS) - 1)).unwrap_or(0)
  }

  /// The same entry when its ledger is counted from another one.
  pub fn with_ledger(self, ledger: u32) -> Self {
    Self::from_parts(self.short(), ledger)
  }
}

/// How entries are written. Hashes are random, so their number alone tells
/// how far apart they are.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Layout {
  ledgers: u32,
  hashes: u64,
  // the lowest bits of a gap are as good as random and stored as they are
  raw_bits: u32,
  odds: Odds,
}

impl Layout {
  fn new(ledgers: u32, hashes: u64) -> Self {
    let gap = (1u64 << SHORT_BITS)
      .checked_div(hashes)
      .unwrap_or(1 << SHORT_BITS)
      .max(1);
    let raw_bits = gap.ilog2().saturating_sub(1);
    let steps = gap >> raw_bits;
    let last_step = 256u64.checked_div(steps.saturating_add(1)).unwrap_or(0);
    Self {
      ledgers,
      hashes,
      raw_bits,
      odds: Odds(vec![u8::try_from(last_step).unwrap_or(u8::MAX)]),
    }
  }

  fn head(&self) -> Vec<u8> {
    let mut head = Packer::default();
    head.number(self.ledgers);
    head.number(self.hashes);
    head.0
  }

  fn from_head(head: &[u8]) -> Option<Self> {
    let mut head = Unpacker(head);
    Some(Self::new(head.number()?, head.number()?))
  }

  /// Both directions: writes `entry`, or reads one and ignores it.
  fn code(&self, coder: &mut impl Coder, last: u64, entry: HashEntry) -> HashEntry {
    let gap = entry.short().wrapping_sub(last);
    let most_steps = (1u64 << SHORT_BITS) >> self.raw_bits;
    let mut steps = 0u64;
    while steps < most_steps && coder.bit(0, steps < gap >> self.raw_bits) {
      steps = steps.saturating_add(1);
    }
    let gap = (steps << self.raw_bits) | coder.raw(self.raw_bits, gap);
    let ledger = coder.below(self.ledgers, entry.ledger());
    HashEntry::from_parts(last.wrapping_add(gap), ledger)
  }

  fn encode(&self, entries: &[HashEntry]) -> Vec<u8> {
    let mut encoder = Encoder::new(&self.odds);
    let mut last = entries.first().map_or(0, |entry| entry.short());
    for entry in entries {
      last = self.code(&mut encoder, last, *entry).short();
    }
    encoder.finish()
  }

  fn decode(&self, first: u64, hashes: usize, bytes: &[u8]) -> Vec<HashEntry> {
    let mut decoder = Decoder::new(&self.odds, bytes);
    let mut last = first;
    let mut entries = Vec::with_capacity(hashes);
    for _ in 0..hashes {
      let entry = self.code(&mut decoder, last, HashEntry(0));
      last = entry.short();
      entries.push(entry);
    }
    entries
  }
}

/// Writes the hashes of a segment. The entries must be sorted, and `count` of
/// them, because their number decides how they are written.
pub fn write(
  folder: &Path,
  first_ledger: u32,
  ledgers: u32,
  count: u64,
  entries: impl Iterator<Item = Result<HashEntry>>,
) -> Result<Seal> {
  let mut blocks = BlockWriter::create(folder, Part::Hashes, first_ledger)?;
  let layout = Layout::new(ledgers, count);
  let mut written = 0u64;
  for_blocks(entries, HASHES_PER_BLOCK, |_, block| {
    let first = block.first().map_or(0, |entry| entry.short());
    written = written.saturating_add(u64::try_from(block.len()).unwrap_or(u64::MAX));
    blocks.push(first, &layout.encode(block))
  })?;
  if written != count {
    let reason = format!("there are {written} hashes, not {count}");
    return Err(Error::Unexpected(reason));
  }
  blocks.finish(&layout.head())
}

#[derive(Debug)]
pub struct HashReader {
  blocks: BlockReader,
  first_ledger: u32,
  layout: Layout,
}

impl HashReader {
  pub fn open(folder: &Path, first_ledger: u32) -> Result<Self> {
    let blocks = BlockReader::open(folder, Part::Hashes, first_ledger)?;
    let layout =
      Layout::from_head(blocks.head()).ok_or_else(|| blocks.damaged("has an unknown head"))?;
    Ok(Self {
      blocks,
      first_ledger,
      layout,
    })
  }

  /// Number of hashes, that of the inner transaction of a fee bump included.
  pub fn hashes(&self) -> u64 {
    self.layout.hashes
  }

  /// All entries, sorted.
  pub fn stream(&self) -> impl Iterator<Item = Result<HashEntry>> {
    Items::new(self.blocks.blocks(), |block| self.block(block))
  }

  pub fn finder(&self) -> Finder<'_> {
    Finder {
      reader: self,
      last: None,
    }
  }

  fn block(&self, block: usize) -> Result<Vec<HashEntry>> {
    let per_block = u64::try_from(HASHES_PER_BLOCK).unwrap_or(1);
    let before = u64::try_from(block)
      .unwrap_or(u64::MAX)
      .saturating_mul(per_block);
    let hashes = self.layout.hashes.saturating_sub(before).min(per_block);
    let first = self.blocks.key(block).unwrap_or(0);
    let bytes = self.blocks.read(block)?;
    let hashes = usize::try_from(hashes).unwrap_or(0);
    Ok(self.layout.decode(first, hashes, &bytes))
  }
}

/// Looks up hashes. It keeps the block it read last, so asking in the order
/// of the hashes reads each block once.
pub struct Finder<'a> {
  reader: &'a HashReader,
  last: Option<(usize, Vec<HashEntry>)>,
}

impl Finder<'_> {
  /// Ledgers that may hold a transaction with this hash. Only the ledger
  /// itself tells whether one does, because the index keeps short hashes.
  pub fn ledgers(&mut self, hash: &[u8; 32]) -> Result<Vec<u32>> {
    let first_ledger = self.reader.first_ledger;
    let offsets = self.offsets(HashEntry::new(hash, 0))?;
    let ledger = |offset: u32| first_ledger.saturating_add(offset);
    Ok(offsets.into_iter().map(ledger).collect())
  }

  /// Whether a lookup of this hash leads to its ledger.
  pub fn finds(&mut self, entry: HashEntry) -> Result<bool> {
    Ok(self.offsets(entry)?.contains(&entry.ledger()))
  }

  fn offsets(&mut self, wanted: HashEntry) -> Result<Vec<u32>> {
    let short = wanted.short();
    let mut found = Vec::new();
    // equal hashes can start at the end of one block and go on in the next
    let mut block = self.reader.blocks.blocks_below(short).saturating_sub(1);
    while self
      .reader
      .blocks
      .key(block)
      .is_some_and(|first| first <= short)
    {
      let entries = self.entries(block)?;
      let start = entries.partition_point(|entry| entry.short() < short);
      let same = entries.iter().skip(start);
      let same = same.take_while(|entry| entry.short() == short);
      found.extend(same.map(|entry| entry.ledger()));
      block = block.saturating_add(1);
    }
    found.dedup();
    Ok(found)
  }

  fn entries(&mut self, block: usize) -> Result<&[HashEntry]> {
    let known = self.last.take().filter(|(known, _)| *known == block);
    let entries = match known {
      Some((_, entries)) => entries,
      None => self.reader.block(block)?,
    };
    Ok(&self.last.insert((block, entries)).1)
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;
  use std::collections::{BTreeMap, BTreeSet};

  fn sorted(hashes: &[([u8; 32], u32)]) -> Vec<HashEntry> {
    let entry = |(hash, ledger): &([u8; 32], u32)| HashEntry::new(hash, *ledger);
    let mut entries: Vec<HashEntry> = hashes.iter().map(entry).collect();
    entries.sort_unstable();
    entries
  }

  fn write_all(folder: &Folder, first: u32, ledgers: u32, entries: &[HashEntry]) -> Seal {
    let count = u64::try_from(entries.len()).unwrap();
    let entries = entries.iter().copied().map(Ok);
    write(folder.path(), first, ledgers, count, entries).unwrap()
  }

  // few different starts, so that equal short hashes occur
  fn hash() -> impl Strategy<Value = [u8; 32]> {
    let start = prop_oneof![
      any::<[u8; 5]>(),
      (0u8..3).prop_map(|last| [9, 9, 9, 9, last]),
      Just([0; 5]),
      Just([255; 5]),
    ];
    (start, any::<u8>()).prop_map(|(start, rest)| {
      let mut hash = [rest; 32];
      hash[..5].copy_from_slice(&start);
      hash
    })
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]
    #[test]
    fn every_hash_leads_to_its_ledger(
      hashes in prop::collection::vec((hash(), 0u32..70_000), 0..3000),
      absent in hash(),
    ) {
      let folder = Folder::create();
      let sorted = sorted(&hashes);
      write_all(&folder, 128_000, 70_000, &sorted);
      let reader = HashReader::open(folder.path(), 128_000).unwrap();
      prop_assert_eq!(usize::try_from(reader.hashes()).unwrap(), hashes.len());
      prop_assert_eq!(reader.stream().collect::<Result<Vec<_>>>().unwrap(), sorted);

      let mut wanted: BTreeMap<u64, BTreeSet<u32>> = BTreeMap::new();
      for (hash, ledger) in &hashes {
        let short = HashEntry::new(hash, 0).short();
        wanted.entry(short).or_default().insert(128_000 + ledger);
      }
      let mut finder = reader.finder();
      for (hash, _) in hashes.iter().chain([&(absent, 0)]) {
        let short = HashEntry::new(hash, 0).short();
        let found = BTreeSet::from_iter(finder.ledgers(hash).unwrap());
        prop_assert_eq!(found, wanted.get(&short).cloned().unwrap_or_default());
      }
    }
  }

  #[test]
  fn equal_hashes_in_several_blocks_are_all_found() {
    let same: Vec<([u8; 32], u32)> = (0..2500).map(|ledger| ([5; 32], ledger)).collect();
    let folder = Folder::create();
    write_all(&folder, 0, 64_000, &sorted(&same));
    let reader = HashReader::open(folder.path(), 0).unwrap();
    let found = reader.finder().ledgers(&[5; 32]).unwrap();
    assert_eq!(found, (0..2500).collect::<Vec<_>>());
    assert!(reader.finder().ledgers(&[4; 32]).unwrap().is_empty());
    let entry = HashEntry::new(&[5; 32], 2499);
    assert!(reader.finder().finds(entry).unwrap());
    let entry = HashEntry::new(&[5; 32], 2500);
    assert!(!reader.finder().finds(entry).unwrap());
  }

  #[test]
  fn a_wrong_number_of_hashes_is_an_error() {
    let folder = Folder::create();
    for (count, fits) in [(0, false), (1, true), (2, false)] {
      let entries = [Ok(HashEntry::new(&[5; 32], 3))].into_iter();
      let written = write(folder.path(), 0, 64_000, count, entries);
      assert_eq!(written.is_ok(), fits, "{count}");
    }
  }

  #[test]
  fn an_entry_takes_little_more_than_its_information() {
    // a pseudo random sequence is enough to look like hashes
    let mut state = 1u64;
    let hashes: Vec<([u8; 32], u32)> = (0..200_000)
      .map(|number| {
        state = state.wrapping_mul(0x5851_f42d_4c95_7f2d).wrapping_add(99);
        let mixed = (state ^ (state >> 29)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let mut hash = [0; 32];
        hash[..8].copy_from_slice(&mixed.to_be_bytes());
        (hash, number % 64_000)
      })
      .collect();
    let folder = Folder::create();
    let seal = write_all(&folder, 0, 64_000, &sorted(&hashes));
    let bits = f64::from(u32::try_from(seal.bytes).unwrap()) * 8.0 / 200_000.0;
    let gap = f64::from(SHORT_BITS) - 200_000f64.log2() + 1.0 / 2f64.ln();
    let ideal = gap + 64_000f64.log2();
    assert!(bits < ideal + 0.35, "{bits} bits, {ideal} at least");
  }
}
