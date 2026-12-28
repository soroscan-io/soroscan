use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::args::hex;
use crate::error::{Error, Result};
use crate::history::blocks::Part;
use crate::history::chain::Link;
use crate::history::chunk::Counts;
use crate::history::dictionary::{Dictionaries, Growth};
use crate::history::file::{NewFile, Seal, at, seal_of};
use crate::run::FIRST_CONTRACT_LEDGER;

/// Changes with every change in the format of a part or of the manifest.
pub const FORMAT_VERSION: u16 = 4;
// Kept nothing of lives. From before there were contracts all files are the
// same.
const FORMAT_WITHOUT_LIVES: u16 = 3;
/// Changes whenever the same ledger would give other rows, lists or sums.
pub const EXTRACTOR_VERSION: u32 = 2;

const FILE: &str = "manifest.json";
const NAMES: [&str; 3] = ["addresses", "tokens", "functions"];

/// Says what an index holds. A segment that is not in here does not exist,
/// whatever files there are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
  format: u16,
  extractor: u32,
  /// Whether every segment has dictionaries of its own.
  pub separate: bool,
  /// In the order of their ledgers.
  pub segments: Vec<Segment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Segment {
  pub first_ledger: u32,
  pub last_ledger: u32,
  pub first_hash: String,
  pub last_hash: String,
  /// These three as the last ledger says them.
  pub protocol: u32,
  pub fee_pool: i64,
  pub total_coins: i64,
  pub counts: Counts,
  /// The dictionaries after this segment, and the hash of what it added.
  pub names: BTreeMap<String, NamesEntry>,
  pub files: BTreeMap<String, FileEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NamesEntry {
  pub pages: u32,
  pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileEntry {
  pub bytes: u64,
  pub sha256: String,
}

impl From<Growth> for NamesEntry {
  fn from(growth: Growth) -> Self {
    Self {
      pages: growth.pages,
      sha256: hex(&growth.sha256),
    }
  }
}

impl From<Seal> for FileEntry {
  fn from(seal: Seal) -> Self {
    Self {
      bytes: seal.bytes,
      sha256: hex(&seal.sha256),
    }
  }
}

#[derive(Serialize, Deserialize)]
struct Stored {
  manifest: Manifest,
  sha256: String,
}

impl Manifest {
  pub fn new(separate: bool) -> Self {
    Self {
      format: FORMAT_VERSION,
      extractor: EXTRACTOR_VERSION,
      separate,
      segments: Vec::new(),
    }
  }

  /// The manifest of a folder that must hold an index.
  pub fn existing(folder: &Path) -> Result<Self> {
    let nothing = || Error::Usage(format!("{} holds no index", folder.display()));
    Self::load(folder)?.ok_or_else(nothing)
  }

  /// None when nothing was built in this folder yet. An index of the format
  /// before that ends before the first contract is one of this format, and says
  /// so once it is saved again.
  pub fn load(folder: &Path) -> Result<Option<Self>> {
    let path = folder.join(FILE);
    let text = match std::fs::read(&path) {
      Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
      outcome => outcome.map_err(at(&path))?,
    };
    let damaged = |reason: String| Error::Damaged {
      path: path.clone(),
      reason,
    };
    let stored: Stored =
      serde_json::from_slice(&text).map_err(|error| damaged(format!("cannot be read: {error}")))?;
    if stored.manifest.sha256()? != stored.sha256 {
      return Err(damaged("does not match its checksum".to_owned()));
    }
    let mut manifest = stored.manifest;
    let versions = (manifest.format, manifest.extractor);
    if versions == (FORMAT_WITHOUT_LIVES, EXTRACTOR_VERSION) {
      let mut segments = manifest.segments.iter();
      if segments.any(|segment| segment.last_ledger >= FIRST_CONTRACT_LEDGER) {
        let reason = format!(
          "is of format 3 and reaches ledger {FIRST_CONTRACT_LEDGER}, but says nothing of the lives of contracts; build this index again"
        );
        return Err(damaged(reason));
      }
      manifest.format = FORMAT_VERSION;
    } else if versions != (FORMAT_VERSION, EXTRACTOR_VERSION) {
      return Err(damaged(format!("has the unknown versions {versions:?}")));
    }
    Ok(Some(manifest))
  }

  /// Replaces the file in one step.
  pub fn save(&self, folder: &Path) -> Result<()> {
    let stored = Stored {
      manifest: self.clone(),
      sha256: self.sha256()?,
    };
    let mut file = NewFile::create(folder.join(FILE))?;
    file.write(&serde_json::to_vec_pretty(&stored)?)?;
    file.finish()?;
    Ok(())
  }

  fn sha256(&self) -> Result<String> {
    Ok(hex(&Sha256::digest(serde_json::to_vec(self)?)))
  }

  pub fn add(&mut self, segment: Segment) {
    self.segments.push(segment);
    self
      .segments
      .sort_unstable_by_key(|segment| segment.first_ledger);
  }

  /// Puts a segment in the place of those whose ledgers it holds.
  pub fn replace(&mut self, segment: Segment) {
    self.segments.retain(|known| {
      known.last_ledger < segment.first_ledger || known.first_ledger > segment.last_ledger
    });
    self.add(segment);
  }

  /// Where the dictionaries of a segment are.
  pub fn names_folder(&self, folder: &Path, segment: &Path) -> PathBuf {
    let parent = if self.separate { segment } else { folder };
    parent.join("names")
  }
}

/// The folder of a segment inside that of the index.
pub fn segment_folder(folder: &Path, first_ledger: u32, last_ledger: u32) -> PathBuf {
  folder.join(format!("{first_ledger:010}-{last_ledger:010}"))
}

impl Segment {
  pub fn new(first: Link, last: Link) -> Self {
    Self {
      first_ledger: first.sequence,
      last_ledger: last.sequence,
      first_hash: hex(&first.hash),
      last_hash: hex(&last.hash),
      protocol: last.protocol,
      fee_pool: last.fee_pool,
      total_coins: last.total_coins,
      counts: Counts::default(),
      names: BTreeMap::new(),
      files: BTreeMap::new(),
    }
  }

  /// What several segments that follow each other say as one. Its files and
  /// names are for the caller to add. None when there are none.
  pub fn joined(segments: &[Self]) -> Option<Self> {
    let (first, last) = (segments.first()?, segments.last()?);
    let mut joined = Self {
      first_ledger: first.first_ledger,
      first_hash: first.first_hash.clone(),
      counts: Counts::default(),
      names: BTreeMap::new(),
      files: BTreeMap::new(),
      ..last.clone()
    };
    for segment in segments {
      joined.counts.add(&segment.counts);
    }
    Some(joined)
  }

  pub fn set_names(&mut self, growth: [Growth; 3]) {
    self.names = names_entries(growth);
  }

  /// How many addresses, tokens and functions it uses.
  pub fn count_names(&mut self, [addresses, tokens, functions]: [u64; 3]) {
    self.counts.addresses = addresses;
    self.counts.tokens = tokens;
    self.counts.functions = functions;
  }

  pub fn set_files(&mut self, seals: Vec<(Part, Seal)>) {
    let entries = seals.into_iter();
    let entries = entries.map(|(part, seal)| (part.name().to_owned(), seal.into()));
    self.files = entries.collect();
  }

  /// Whether it has a file of this part.
  pub fn has(&self, part: Part) -> bool {
    part != Part::Lives || self.counts.lives > 0
  }

  /// Opens one of its parts.
  pub fn open<R>(&self, index: &Path, open: impl Fn(&Path, u32) -> Result<R>) -> Result<R> {
    open(&self.folder(index), self.first_ledger)
  }

  /// Fails unless the files on disk are those that were written.
  pub fn check_files(&self, index: &Path) -> Result<()> {
    for part in Part::ALL.into_iter().filter(|part| self.has(*part)) {
      let path = self.folder(index).join(part.name());
      let seal = seal_of(&path, 0, u64::MAX)?;
      let found = FileEntry::from(seal);
      if self.files.get(part.name()) != Some(&found) {
        let reason = "is not the file that the manifest names".to_owned();
        return Err(Error::Damaged { path, reason });
      }
    }
    Ok(())
  }

  /// Fails unless the names that came with it are those that were written.
  /// The dictionaries had so many pages before.
  pub fn check_names(&self, names: &Path, pages_before: [u32; 3]) -> Result<()> {
    let growth = Dictionaries::growth(names, pages_before, self.pages())?;
    if names_entries(growth) != self.names {
      let reason = "holds other names than the manifest says".to_owned();
      let path = names.to_owned();
      return Err(Error::Damaged { path, reason });
    }
    Ok(())
  }

  /// Size of its files.
  pub fn bytes(&self) -> u64 {
    let bytes = self.files.values().map(|file| file.bytes);
    bytes.fold(0, u64::saturating_add)
  }

  /// What it holds, for a message.
  pub fn summary(&self) -> String {
    format!(
      "{}-{}: {} transactions, {} rows, {} bytes",
      self.first_ledger,
      self.last_ledger,
      self.counts.transactions,
      self.counts.rows,
      self.bytes()
    )
  }

  /// Lengths of the dictionaries in pages, as `Dictionaries::open` takes them.
  pub fn pages(&self) -> [u32; 3] {
    NAMES.map(|name| self.names.get(name).map_or(0, |entry| entry.pages))
  }

  pub fn folder(&self, index: &Path) -> PathBuf {
    segment_folder(index, self.first_ledger, self.last_ledger)
  }

  /// What the next ledger has to follow.
  pub fn end(&self) -> Result<Link> {
    let hash = from_hex(&self.last_hash)
      .ok_or_else(|| Error::Unexpected("the manifest has a hash that is none".to_owned()))?;
    Ok(Link {
      sequence: self.last_ledger,
      hash,
      protocol: self.protocol,
      fee_pool: self.fee_pool,
      total_coins: self.total_coins,
    })
  }
}

fn names_entries(growth: [Growth; 3]) -> BTreeMap<String, NamesEntry> {
  let entries = NAMES.into_iter().zip(growth);
  let entries = entries.map(|(name, growth)| (name.to_owned(), growth.into()));
  entries.collect()
}

fn from_hex(text: &str) -> Option<[u8; 32]> {
  let mut out = [0; 32];
  if text.len() != 64 || !text.is_ascii() {
    return None;
  }
  for (place, slot) in out.iter_mut().enumerate() {
    let start = place.checked_mul(2)?;
    let digits = text.get(start..start.checked_add(2)?)?;
    *slot = u8::from_str_radix(digits, 16).ok()?;
  }
  Some(out)
}

#[cfg(test)]
pub mod tests {
  use super::*;
  use crate::history::file::tests::Folder;

  /// Changes the number of the format and nothing else.
  pub fn set_format(folder: &Path, format: u16) {
    let manifest = Manifest::existing(folder).unwrap();
    let manifest = Manifest { format, ..manifest };
    manifest.save(folder).unwrap();
  }

  fn manifest() -> Manifest {
    let mut manifest = Manifest::new(false);
    let mut segment = Segment::new(Link::GENESIS, Link::GENESIS);
    segment.set_names(
      [Growth {
        pages: 3,
        sha256: [1; 32],
      }; 3],
    );
    manifest.add(segment);
    manifest
  }

  #[test]
  fn a_manifest_comes_back() {
    let folder = Folder::create();
    assert_eq!(Manifest::load(folder.path()).unwrap(), None);
    manifest().save(folder.path()).unwrap();
    let loaded = Manifest::load(folder.path()).unwrap().unwrap();
    assert_eq!(loaded, manifest());
    let segment = loaded.segments.first().unwrap();
    assert_eq!(segment.end().unwrap(), Link::GENESIS);
    assert_eq!(segment.pages(), [3, 3, 3]);
  }

  #[test]
  fn a_changed_or_cut_manifest_is_refused() {
    let folder = Folder::create();
    let path = folder.path().join(FILE);
    manifest().save(folder.path()).unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    for damaged in [
      text.replace("\"pages\": 3", "\"pages\": 4"),
      text.replace("\"first_ledger\": 1", "\"first_ledger\": 2"),
      text.replace("\"separate\": false", "\"separate\": true"),
      text[..text.len() - 9].to_owned(),
    ] {
      assert_ne!(damaged, text);
      std::fs::write(&path, damaged).unwrap();
      assert!(Manifest::load(folder.path()).is_err());
    }
  }

  #[test]
  fn a_joined_segment_starts_as_the_first_and_ends_as_the_last() {
    let link = |number: u8| Link {
      sequence: number.into(),
      hash: [number; 32],
      protocol: number.into(),
      fee_pool: number.into(),
      total_coins: number.into(),
    };
    let segments = [(2, 3), (4, 5), (6, 7)];
    let segments = segments.map(|(first, last)| Segment::new(link(first), link(last)));
    let joined = Segment::joined(&segments).unwrap();
    assert_eq!(joined, Segment::new(link(2), link(7)));
    assert_eq!(joined.end().unwrap(), link(7));
    assert_eq!(Segment::joined(&[]), None);
  }

  #[test]
  fn another_version_is_refused() {
    let folder = Folder::create();
    for (format, extractor) in [(4, 3), (4, 1), (5, 2), (2, 2), (3, 1), (3, 3)] {
      let other = Manifest {
        format,
        extractor,
        ..manifest()
      };
      other.save(folder.path()).unwrap();
      let error = Manifest::load(folder.path()).unwrap_err().to_string();
      let wanted = format!("has the unknown versions ({format}, {extractor})");
      assert!(error.ends_with(&wanted), "{error}");
    }
  }

  #[test]
  fn format_3_is_accepted_only_from_before_the_first_contract() {
    let folder = Folder::create();
    let path = folder.path().join(FILE);
    let segment = |first, last| {
      let link = |sequence| Link {
        sequence,
        ..Link::GENESIS
      };
      Segment::new(link(first), link(last))
    };
    let mut known = manifest();
    known.add(segment(50_432_000, 50_457_423));
    known.save(folder.path()).unwrap();
    let text = std::fs::read(&path).unwrap();
    set_format(folder.path(), 3);
    let before = std::fs::read(&path).unwrap();
    assert_ne!(before, text);
    let loaded = Manifest::existing(folder.path()).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), before);
    loaded.save(folder.path()).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), text);

    for later in [(50_457_424, 50_457_424), (50_432_000, 50_495_999)] {
      let mut known = manifest();
      known.add(segment(later.0, later.1));
      known.save(folder.path()).unwrap();
      assert_eq!(Manifest::existing(folder.path()).unwrap(), known);
      set_format(folder.path(), 3);
      let error = Manifest::load(folder.path()).unwrap_err().to_string();
      assert!(error.contains("says nothing of the lives"), "{error}");
    }
  }

  #[test]
  fn a_segment_without_a_line_about_lives_does_not_mention_them() {
    let mut segment = Segment::new(Link::GENESIS, Link::GENESIS);
    for (lives, mentioned) in [(0, false), (1, true)] {
      segment.counts.lives = lives;
      let text = serde_json::to_string(&segment).unwrap();
      assert_eq!(text.contains("lives"), mentioned);
      assert_eq!(segment.has(Part::Lives), mentioned);
      assert_eq!(serde_json::from_str::<Segment>(&text).unwrap(), segment);
    }
  }
}
