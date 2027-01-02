use std::fs::File;
use std::ops::Range;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};

use crate::error::{Error, Result};
use crate::history::checksum::Checksum;
use crate::history::file::{NewFile, Seal, at, length};
use crate::history::number_list::NumberList;

const MAGIC: [u8; 4] = *b"SHIX";
const HEADER_BYTES: u64 = 12;
const FOOTER_BYTES: u64 = 20;
const CHECKSUM_BYTES: u64 = 4;
const ENTRY_BYTES: usize = 12;

/// A kind of file made of blocks.
pub trait Layout: Copy {
  fn name(self) -> &'static str;

  fn version(self) -> u16;
}

/// The files of a segment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Part {
  Hashes,
  Rows,
  Accounts,
  Contracts,
  Tokens,
  Arguments,
  Ledgers,
  Days,
  /// Only there when a line stands in it.
  Lives,
}

impl Part {
  pub const ALL: [Self; 9] = [
    Self::Hashes,
    Self::Rows,
    Self::Accounts,
    Self::Contracts,
    Self::Tokens,
    Self::Arguments,
    Self::Ledgers,
    Self::Days,
    Self::Lives,
  ];

  pub fn name(self) -> &'static str {
    match self {
      Self::Hashes => "hashes",
      Self::Rows => "rows",
      Self::Accounts => "accounts",
      Self::Contracts => "contracts",
      Self::Tokens => "tokens",
      Self::Arguments => "args",
      Self::Ledgers => "ledgers",
      Self::Days => "days",
      Self::Lives => "lives",
    }
  }
}

impl Layout for Part {
  fn name(self) -> &'static str {
    Self::name(self)
  }

  // changes with every change of the bytes in this part, so a file of another
  // version is refused and never misread; for calls the head of `args` says it,
  // because files without calls stay as they are
  fn version(self) -> u16 {
    match self {
      Self::Days => 2,
      Self::Hashes
      | Self::Rows
      | Self::Accounts
      | Self::Contracts
      | Self::Tokens
      | Self::Arguments
      | Self::Ledgers
      | Self::Lives => 1,
    }
  }
}

// the name and the first ledger of its segment stand in every part, so a
// file that ended up in the wrong place is noticed
fn header(part: impl Layout, first_ledger: u32) -> [u8; 12] {
  let mut header = [0; 12];
  let fields = MAGIC
    .into_iter()
    .chain(part.version().to_le_bytes())
    .chain(part.name().bytes().take(2))
    .chain(first_ledger.to_le_bytes());
  for (slot, byte) in header.iter_mut().zip(fields) {
    *slot = byte;
  }
  header
}

/// Writes a part as blocks that can be read one by one. Each has a key; keys
/// never fall, so a reader finds a block by searching for its key.
pub struct BlockWriter {
  file: NewFile,
  header: [u8; 12],
  directory: Vec<u8>,
  blocks: u32,
}

impl BlockWriter {
  pub fn create(folder: &Path, part: impl Layout, first_ledger: u32) -> Result<Self> {
    let mut file = NewFile::create(folder.join(part.name()))?;
    let header = header(part, first_ledger);
    file.write(&header)?;
    Ok(Self {
      file,
      header,
      directory: Vec::new(),
      blocks: 0,
    })
  }

  pub fn push(&mut self, key: u64, payload: &[u8]) -> Result<()> {
    let size = u32::try_from(payload.len())
      .map_err(|_| Error::Unexpected("a block is larger than 4 GB".to_owned()))?;
    let checksum = block_checksum(self.header, self.blocks, payload);
    self.file.write(payload)?;
    self.file.write(&checksum.to_le_bytes())?;
    self.directory.extend(key.to_le_bytes());
    self.directory.extend(size.to_le_bytes());
    self.blocks = self.blocks.saturating_add(1);
    Ok(())
  }

  pub fn is_empty(&self) -> bool {
    self.blocks == 0
  }

  /// Ends the file with what a reader needs before the first block.
  pub fn finish(mut self, head: &[u8]) -> Result<Seal> {
    let head_bytes = u32::try_from(head.len())
      .map_err(|_| Error::Unexpected("a head is larger than 4 GB".to_owned()))?;
    let mut footer = Vec::new();
    footer.extend(self.file.position().to_le_bytes());
    footer.extend(head_bytes.to_le_bytes());
    footer.extend(self.blocks.to_le_bytes());
    let Checksum(sum) = Checksum::default()
      .with(&self.header)
      .with(head)
      .with(&self.directory)
      .with(&footer);
    footer.extend(sum.to_le_bytes());
    self.file.write(head)?;
    self.file.write(&self.directory)?;
    self.file.write(&footer)?;
    self.file.finish()
  }
}

// the number of the block is part of its checksum, so two blocks that changed
// places are noticed
fn block_checksum(header: [u8; 12], block: u32, payload: &[u8]) -> u32 {
  let Checksum(sum) = Checksum::default()
    .with(&header)
    .with(&block.to_le_bytes())
    .with(payload);
  sum
}

/// Reads the blocks of a part. Every read checks what it returns.
#[derive(Debug)]
pub struct BlockReader {
  file: File,
  path: PathBuf,
  header: [u8; 12],
  head: Vec<u8>,
  keys: NumberList,
  // where each block starts, then where the last one ends
  starts: NumberList,
}

impl BlockReader {
  pub fn open(folder: &Path, part: impl Layout, first_ledger: u32) -> Result<Self> {
    let path = folder.join(part.name());
    let file = File::open(&path).map_err(at(&path))?;
    let mut reader = Self {
      file,
      path,
      header: header(part, first_ledger),
      head: Vec::new(),
      keys: NumberList::default(),
      starts: NumberList::default(),
    };
    reader.read_directory()?;
    Ok(reader)
  }

  fn read_directory(&mut self) -> Result<()> {
    let size = self.file.metadata().map_err(at(&self.path))?.len();
    if size < HEADER_BYTES.saturating_add(FOOTER_BYTES) {
      return Err(self.damaged("is too short"));
    }
    if self.read_at(0, HEADER_BYTES)? != self.header {
      return Err(self.damaged("is another part, segment or format version"));
    }
    let footer_start = size.saturating_sub(FOOTER_BYTES);
    let footer = self.read_at(footer_start, FOOTER_BYTES)?;
    let (fields, checksum) = footer.split_at(footer.len().saturating_sub(4));
    let (blocks_end, sizes) = fields.split_at(8);
    let (head_bytes, blocks) = sizes.split_at(4);
    let blocks_end = number(blocks_end);
    let head_bytes = number(head_bytes);
    let directory_bytes = number(blocks).saturating_mul(length(&[0; ENTRY_BYTES]));
    let expected = blocks_end
      .saturating_add(head_bytes)
      .saturating_add(directory_bytes);
    if expected != footer_start {
      return Err(self.damaged("ends in the wrong place"));
    }
    let head = self.read_at(blocks_end, head_bytes)?;
    let directory = self.read_at(blocks_end.saturating_add(head_bytes), directory_bytes)?;
    let Checksum(found) = Checksum::default()
      .with(&self.header)
      .with(&head)
      .with(&directory)
      .with(fields);
    if u64::from(found) != number(checksum) {
      return Err(self.damaged("has a damaged directory"));
    }
    self.head = head;
    self.set_blocks(&directory);
    Ok(())
  }

  fn set_blocks(&mut self, directory: &[u8]) {
    let (entries, _) = directory.as_chunks::<ENTRY_BYTES>();
    let entries = entries.iter().map(|entry| entry.split_at(8));
    self.keys = entries.clone().map(|(key, _)| number(key)).collect();
    let ends = entries.scan(HEADER_BYTES, |end, (_, size)| {
      *end = end
        .saturating_add(number(size))
        .saturating_add(CHECKSUM_BYTES);
      Some(*end)
    });
    self.starts = std::iter::once(HEADER_BYTES).chain(ends).collect();
  }

  fn read_at(&self, start: u64, size: u64) -> Result<Vec<u8>> {
    let mut bytes = vec![0; usize::try_from(size).unwrap_or(0)];
    self
      .file
      .read_exact_at(&mut bytes, start)
      .map_err(at(&self.path))?;
    Ok(bytes)
  }

  pub fn damaged(&self, reason: &str) -> Error {
    Error::Damaged {
      path: self.path.clone(),
      reason: reason.to_owned(),
    }
  }

  pub fn head(&self) -> &[u8] {
    &self.head
  }

  /// The head for a caller who needs it only once.
  pub fn take_head(&mut self) -> Vec<u8> {
    std::mem::take(&mut self.head)
  }

  pub fn blocks(&self) -> usize {
    self.keys.count()
  }

  pub fn key(&self, block: usize) -> Option<u64> {
    self.keys.get(block)
  }

  /// How many blocks start with a key below `key`.
  pub fn blocks_below(&self, key: u64) -> usize {
    self.keys.below(key)
  }

  /// Bytes that blocks in a row take in the file, their entries in the
  /// directory included.
  pub fn bytes(&self, blocks: Range<usize>) -> u64 {
    let start = self.starts.get(blocks.start).unwrap_or(0);
    let end = self.starts.get(blocks.end).unwrap_or(start);
    let entries =
      length(&[0; ENTRY_BYTES]).saturating_mul(u64::try_from(blocks.len()).unwrap_or(0));
    end.saturating_sub(start).saturating_add(entries)
  }

  pub fn read(&self, block: usize) -> Result<Vec<u8>> {
    let end = self.starts.get(block.saturating_add(1));
    let (Some(start), Some(end)) = (self.starts.get(block), end) else {
      return Err(self.damaged("has fewer blocks than another part says"));
    };
    let mut payload = self.read_at(start, end.saturating_sub(start))?;
    let checksum = payload.split_off(payload.len().saturating_sub(4));
    let number_of_block = u32::try_from(block).unwrap_or(u32::MAX);
    let found = block_checksum(self.header, number_of_block, &payload);
    if u64::from(found) != number(&checksum) {
      return Err(self.damaged(&format!("has damage in block {block}")));
    }
    Ok(payload)
  }
}

fn number(bytes: &[u8]) -> u64 {
  bytes
    .iter()
    .rev()
    .fold(0, |number, byte| (number << 8) | u64::from(*byte))
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;

  fn write(folder: &Path, part: Part, first_ledger: u32, blocks: &[Vec<u8>]) -> Seal {
    let mut writer = BlockWriter::create(folder, part, first_ledger).unwrap();
    for (key, block) in (0..).step_by(10).zip(blocks) {
      writer.push(key, block).unwrap();
    }
    writer.finish(b"head").unwrap()
  }

  fn read_all(folder: &Path) -> Result<Vec<Vec<u8>>> {
    let reader = BlockReader::open(folder, Part::Rows, 64_000)?;
    assert_eq!(reader.head(), b"head");
    (0..reader.blocks())
      .map(|block| reader.read(block))
      .collect()
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(40))]
    #[test]
    fn blocks_come_back_and_any_changed_byte_is_noticed(
      blocks in prop::collection::vec(prop::collection::vec(any::<u8>(), 0..60), 0..6),
      place in any::<prop::sample::Index>(),
      flip in 1u8..,
    ) {
      let folder = Folder::create();
      write(folder.path(), Part::Rows, 64_000, &blocks);
      prop_assert_eq!(read_all(folder.path()).unwrap(), blocks);

      let path = folder.path().join("rows");
      let mut bytes = std::fs::read(&path).unwrap();
      let place = place.index(bytes.len());
      bytes[place] ^= flip;
      std::fs::write(&path, &bytes).unwrap();
      prop_assert!(read_all(folder.path()).is_err());
    }

    #[test]
    fn a_cut_file_is_noticed(cut in 1usize..200) {
      let folder = Folder::create();
      write(folder.path(), Part::Rows, 64_000, &[vec![7; 90], vec![8; 90]]);
      let path = folder.path().join("rows");
      let bytes = std::fs::read(&path).unwrap();
      std::fs::write(&path, &bytes[..bytes.len().saturating_sub(cut)]).unwrap();
      prop_assert!(BlockReader::open(folder.path(), Part::Rows, 64_000).is_err());
    }
  }

  #[test]
  fn a_file_of_another_segment_or_part_is_refused() {
    let folder = Folder::create();
    write(folder.path(), Part::Rows, 0, &[vec![1]]);
    assert!(BlockReader::open(folder.path(), Part::Rows, 64_000).is_err());
    std::fs::rename(folder.path().join("rows"), folder.path().join("hashes")).unwrap();
    assert!(BlockReader::open(folder.path(), Part::Hashes, 0).is_err());
  }

  #[test]
  fn finds_blocks_by_their_key() {
    let folder = Folder::create();
    write(
      folder.path(),
      Part::Rows,
      64_000,
      &[vec![1], vec![2], vec![3]],
    );
    let reader = BlockReader::open(folder.path(), Part::Rows, 64_000).unwrap();
    let below: Vec<usize> = [0, 1, 10, 11, 99]
      .into_iter()
      .map(|key| reader.blocks_below(key))
      .collect();
    assert_eq!(below, [0, 1, 1, 2, 3]);
    assert!(reader.read(3).is_err());
  }
}
