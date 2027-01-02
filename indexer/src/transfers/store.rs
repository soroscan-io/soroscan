use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::args::hex;
use crate::error::{Error, Result, ledger_error};
use crate::history::blocks::{BlockReader, BlockWriter, Layout};
use crate::history::dictionary::{Growth, PAGE_BYTES};
use crate::history::file::{NewFile, Seal, at, seal_of, sync_folder_of};
use crate::history::room::Room;
use crate::history::store::{Lock, lock};
use crate::transfers::book::{Book, Names};
use crate::transfers::extract::LedgerTransfers;
use crate::transfers::list::{Line, ListReader, Side, write};
use crate::transfers::numbers::{Numbers, put};
use crate::transfers::transfer::Moment;

/// Changes with every change in the format of a file or of the manifest.
const FORMAT_VERSION: u16 = 2;
/// Changes whenever the same ledger would give other transfers.
const EXTRACTOR_VERSION: u32 = 3;
const FILE: &str = "manifest.json";

/// Says what an index holds. A segment that is not in here does not exist,
/// whatever files there are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
  format: u16,
  extractor: u32,
  /// In the order of their ledgers, each the one after that before it.
  pub segments: Vec<Segment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Segment {
  pub first_ledger: u32,
  pub last_ledger: u32,
  pub first_hash: String,
  pub last_hash: String,
  pub transfers: u64,
  /// Lengths of the lists of addresses and tokens after this segment.
  pub name_pages: [u32; 2],
  /// SHA-256 of what it added to them.
  pub names: [String; 2],
  pub files: BTreeMap<String, File>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct File {
  pub bytes: u64,
  pub sha256: String,
}

impl From<Seal> for File {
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
  /// None when nothing was built in this folder yet.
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
    let manifest = stored.manifest;
    if manifest.sha256()? != stored.sha256 {
      return Err(damaged("does not match its checksum".to_owned()));
    }
    let versions = (manifest.format, manifest.extractor);
    if versions != (FORMAT_VERSION, EXTRACTOR_VERSION) {
      return Err(damaged(format!("has the unknown versions {versions:?}")));
    }
    Ok(Some(manifest))
  }

  fn save(&self, folder: &Path) -> Result<()> {
    let stored = Stored {
      manifest: self.clone(),
      sha256: self.sha256()?,
    };
    let mut file = NewFile::create(folder.join(FILE))?;
    file.write(&serde_json::to_vec_pretty(&stored)?)?;
    file.finish().map(drop)
  }

  fn sha256(&self) -> Result<String> {
    Ok(hex(&Sha256::digest(serde_json::to_vec(self)?)))
  }

  fn name_pages(&self) -> [u32; 2] {
    let last = self.segments.last();
    last.map_or([0; 2], |segment| segment.name_pages)
  }
}

impl Segment {
  pub fn folder(&self, index: &Path) -> PathBuf {
    index.join(format!(
      "{:010}-{:010}",
      self.first_ledger, self.last_ledger
    ))
  }
}

/// When each ledger of a segment closed.
#[derive(Clone, Copy)]
struct Times;

impl Layout for Times {
  fn name(self) -> &'static str {
    "times"
  }

  fn version(self) -> u16 {
    1
  }
}

fn write_times(folder: &Path, first_ledger: u32, times: &[u64]) -> Result<Seal> {
  let mut bytes = Vec::new();
  let mut before = 0;
  for time in times {
    let step = time.checked_sub(before);
    let step = step.ok_or_else(|| Error::Unexpected("a ledger closed too early".to_owned()))?;
    put(&mut bytes, step.into());
    before = *time;
  }
  let mut writer = BlockWriter::create(folder, Times, first_ledger)?;
  writer.push(0, &bytes)?;
  writer.finish(&[])
}

fn read_times(folder: &Path, first_ledger: u32, last_ledger: u32) -> Result<Vec<u64>> {
  let reader = BlockReader::open(folder, Times, first_ledger)?;
  let bytes = reader.read(0)?;
  let mut numbers = Numbers(&bytes);
  let mut time = 0u64;
  let times = (first_ledger..=last_ledger).map(|_| {
    let step = u64::try_from(numbers.wide()?).ok()?;
    time = time.checked_add(step)?;
    Some(time)
  });
  let times = times.collect::<Option<Vec<u64>>>();
  let times = times.filter(|_| numbers.0.is_empty());
  times.ok_or_else(|| reader.damaged("has other ledgers than its segment"))
}

/// Adds segments to an index, each only after it was read back.
pub struct Store {
  room: Room,
  manifest: Manifest,
  names: Names,
  // held for as long as the store lives, so that no second one can open
  _lock: Lock,
}

impl Store {
  pub fn open(room: Room) -> Result<Self> {
    let folder = room.folder.as_path();
    std::fs::create_dir_all(folder.join("names")).map_err(at(folder))?;
    let lock = lock(folder)?;
    let manifest = Manifest::load(folder)?.unwrap_or(Manifest {
      format: FORMAT_VERSION,
      extractor: EXTRACTOR_VERSION,
      segments: Vec::new(),
    });
    let names = Names::open(&folder.join("names"), manifest.name_pages())?;
    Ok(Self {
      room,
      manifest,
      names,
      _lock: lock,
    })
  }

  /// Builds one segment of these ledgers, which have to be all from the first
  /// to the last one and to follow those of the segment before.
  /// The store is gone after an error, because its names can be ahead of its
  /// manifest then.
  pub async fn build(
    mut self,
    ledgers: impl Stream<Item = Result<LedgerTransfers>>,
    first: u32,
    last: u32,
  ) -> Result<Self> {
    self.room.check()?;
    let before = self.manifest.segments.last();
    if before.is_some_and(|before| before.last_ledger.checked_add(1) != Some(first)) {
      let reason = format!("{first} does not follow the last ledger of this index");
      return Err(Error::Usage(reason));
    }
    let started = Instant::now();
    let mut chain = before.map(|before| before.last_hash.clone());
    let mut first_hash = None;
    let (mut book, mut times) = (Book::default(), Vec::new());
    let mut ledgers = std::pin::pin!(ledgers);
    for sequence in first..=last {
      let ledger = ledgers.next().await.transpose()?;
      let ledger = ledger.filter(|ledger| ledger.sequence == sequence);
      let ledger = ledger.ok_or(Error::NotAvailable(sequence))?;
      if chain.is_some_and(|hash| hash != hex(&ledger.previous_hash)) {
        let reason = "does not follow the ledger before it";
        return Err(ledger_error(sequence, reason));
      }
      let hash = hex(&ledger.hash);
      first_hash.get_or_insert_with(|| hash.clone());
      chain = Some(hash);
      times.push(ledger.close_time);
      for transfer in &ledger.transfers {
        book.add(&mut self.names, transfer)?;
      }
    }
    let (Some(first_hash), Some(last_hash)) = (first_hash, chain) else {
      return Err(Error::Usage(format!("{first}-{last} has no ledger")));
    };
    let read = started.elapsed();
    let growth = self.names.save()?;
    sync_folder_of(&self.room.folder.join("names/addresses"))?;
    let segment = Segment {
      first_ledger: first,
      last_ledger: last,
      first_hash,
      last_hash,
      transfers: u64::try_from(book.count()).unwrap_or(u64::MAX),
      name_pages: growth.map(|growth| growth.pages),
      names: growth.map(|growth: Growth| hex(&growth.sha256)),
      files: BTreeMap::new(),
    };
    let segment = self.seal(segment, book, &times)?;
    eprintln!(
      "transfers: {first}-{last} with {} transfers, read in {read:.0?}, done after {:.0?}",
      segment.transfers,
      started.elapsed()
    );
    self.manifest.segments.push(segment);
    self.manifest.save(&self.room.folder)?;
    Ok(self)
  }

  fn seal(&self, mut segment: Segment, mut book: Book, times: &[u64]) -> Result<Segment> {
    let folder = segment.folder(&self.room.folder);
    // a build that stopped can have left half a segment
    if folder.exists() {
      std::fs::remove_dir_all(&folder).map_err(at(&folder))?;
    }
    std::fs::create_dir_all(&folder).map_err(at(&folder))?;
    let first = segment.first_ledger;
    let differs = |name: &str| Error::Damaged {
      path: folder.join(name),
      reason: "does not give back what was written".to_owned(),
    };
    for side in Side::BOTH {
      book.sort(side);
      let seal = write(&folder, side, first, book.lines(side))?;
      let list = ListReader::open(&folder, side, first)?;
      let mut wanted = book.lines(side);
      for line in list.lines() {
        if wanted.next() != Some(line?) {
          return Err(differs(side.name()));
        }
      }
      if wanted.next().is_some() {
        return Err(differs(side.name()));
      }
      segment.files.insert(side.name().to_owned(), seal.into());
    }
    let seal = write_times(&folder, first, times)?;
    if read_times(&folder, first, segment.last_ledger)? != times {
      return Err(differs(Times.name()));
    }
    segment.files.insert(Times.name().to_owned(), seal.into());
    Ok(segment)
  }
}

struct Opened {
  first_ledger: u32,
  last_ledger: u32,
  sent: ListReader,
  received: ListReader,
  times: Vec<u64>,
}

impl Opened {
  fn list(&self, side: Side) -> &ListReader {
    match side {
      Side::Sent => &self.sent,
      Side::Received => &self.received,
    }
  }
}

/// Answers from an index.
pub struct Index {
  pub names: Names,
  manifest: Manifest,
  segments: Vec<Opened>,
}

impl Index {
  pub fn open(folder: &Path) -> Result<Self> {
    let nothing = || Error::Usage(format!("{} holds no transfers", folder.display()));
    let manifest = Manifest::load(folder)?;
    let manifest = manifest.filter(|manifest| !manifest.segments.is_empty());
    let manifest = manifest.ok_or_else(nothing)?;
    let segments = manifest.segments.iter().map(|segment| {
      let path = segment.folder(folder);
      let (first_ledger, last_ledger) = (segment.first_ledger, segment.last_ledger);
      Ok(Opened {
        first_ledger,
        last_ledger,
        sent: ListReader::open(&path, Side::Sent, first_ledger)?,
        received: ListReader::open(&path, Side::Received, first_ledger)?,
        times: read_times(&path, first_ledger, last_ledger)?,
      })
    });
    Ok(Self {
      names: Names::open(&folder.join("names"), manifest.name_pages())?,
      segments: segments.collect::<Result<_>>()?,
      manifest,
    })
  }

  pub fn manifest(&self) -> &Manifest {
    &self.manifest
  }

  pub fn first_ledger(&self) -> u32 {
    self
      .segments
      .first()
      .map_or(0, |segment| segment.first_ledger)
  }

  pub fn last_ledger(&self) -> u32 {
    self
      .segments
      .last()
      .map_or(0, |segment| segment.last_ledger)
  }

  /// When a ledger closed, in seconds since 1970.
  pub fn close_time(&self, ledger: u32) -> Result<u64> {
    let mut segments = self.segments.iter();
    let segment = segments.find(|segment| ledger <= segment.last_ledger);
    let time = segment.and_then(|segment| {
      let place = ledger.checked_sub(segment.first_ledger)?;
      segment.times.get(usize::try_from(place).ok()?).copied()
    });
    time.ok_or_else(|| Error::Unexpected(format!("ledger {ledger} is not in the index")))
  }

  /// The first transfers of an address after a moment, at most `most`.
  pub fn after(&self, side: Side, party: u32, after: Moment, most: usize) -> Result<Vec<Line>> {
    let mut lines = Vec::new();
    let later = self
      .segments
      .iter()
      .filter(|segment| segment.last_ledger >= after.ledger);
    for segment in later {
      if lines.len() >= most {
        break;
      }
      segment.list(side).after(party, after, most, &mut lines)?;
    }
    Ok(lines)
  }

  /// The last transfers of an address before a moment, the newest first.
  pub fn before(&self, side: Side, party: u32, before: Moment, most: usize) -> Result<Vec<Line>> {
    let mut lines = Vec::new();
    let segments = self.segments.iter().rev();
    for segment in segments.filter(|segment| segment.first_ledger <= before.ledger) {
      if lines.len() >= most {
        break;
      }
      segment.list(side).before(party, before, most, &mut lines)?;
    }
    Ok(lines)
  }

  /// Fails unless all files are those that were written.
  pub fn check_files(&self, folder: &Path) -> Result<()> {
    let mut pages = [0; 2];
    for segment in &self.manifest.segments {
      for (name, file) in &segment.files {
        let path = segment.folder(folder).join(name);
        if File::from(seal_of(&path, 0, u64::MAX)?) != *file {
          let reason = "is not the file that the manifest names".to_owned();
          return Err(Error::Damaged { path, reason });
        }
      }
      for (place, name) in ["addresses", "tokens"].into_iter().enumerate() {
        check_names(&folder.join("names").join(name), segment, place, pages)?;
      }
      pages = segment.name_pages;
    }
    Ok(())
  }
}

fn check_names(path: &Path, segment: &Segment, place: usize, before: [u32; 2]) -> Result<()> {
  let bytes = |pages: [u32; 2]| {
    let pages = pages.get(place).copied().unwrap_or(0);
    u64::from(pages).saturating_mul(PAGE_BYTES)
  };
  let start = bytes(before);
  let seal = seal_of(path, start, bytes(segment.name_pages).saturating_sub(start))?;
  if segment.names.get(place) != Some(&hex(&seal.sha256)) {
    return Err(Error::Damaged {
      path: path.to_owned(),
      reason: "is not the file that the manifest names".to_owned(),
    });
  }
  Ok(())
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::model::Address;
  use crate::transfers::sample::{
    FIRST, PARTIES, built, ledgers, party, room, some_transfers, transfer,
  };
  use crate::transfers::transfer::Transfer;
  use futures_util::stream::iter;
  use proptest::prelude::*;

  const LAST: u32 = FIRST + 11;

  fn side_of(transfer: &Transfer, side: Side) -> Option<Address> {
    match side {
      Side::Sent => transfer.from,
      Side::Received => transfer.to,
    }
  }

  // all pages of a list, one after the other
  fn walk(index: &Index, side: Side, number: u32, most: usize, is_up: bool) -> Vec<Line> {
    let mut all: Vec<Line> = Vec::new();
    let mut at = if is_up { Moment::START } else { Moment::END };
    loop {
      let page = if is_up {
        index.after(side, number, at, most).unwrap()
      } else {
        index.before(side, number, at, most).unwrap()
      };
      assert!(page.len() <= most);
      let Some(last) = page.last() else {
        return all;
      };
      at = last.moment;
      all.extend(page);
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn every_page_walk_gives_each_transfer_once(
      transfers in some_transfers(),
      each in 1..13usize,
      most in 1..9usize,
    ) {
      let folder = Folder::create();
      let index = built(&folder, &transfers, LAST, each);
      index.check_files(folder.path()).unwrap();
      for side in Side::BOTH {
        for address in (0..PARTIES).map(party) {
          let wanted = transfers.iter().filter(|it| side_of(it, side) == Some(address));
          let mut wanted: Vec<Transfer> = wanted.copied().collect();
          let Some(number) = index.names.number(&address).unwrap() else {
            prop_assert!(wanted.is_empty());
            continue;
          };
          for is_up in [true, false] {
            let lines = walk(&index, side, number, most, is_up);
            let found = lines.iter().map(|line| index.names.transfer(side, line).unwrap());
            prop_assert_eq!(&found.collect::<Vec<_>>(), &wanted);
            wanted.reverse();
          }
        }
      }
    }
  }

  #[test]
  fn a_list_of_many_blocks_has_no_seams() {
    let transfers: Vec<Transfer> = (0..30_000u32)
      .map(|number| {
        let from = u8::try_from(number % 7 % 3).unwrap();
        transfer(
          FIRST + number / 4000,
          number % 4000,
          from,
          from + 1,
          number.into(),
        )
      })
      .collect();
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 12);
    for address in (0..4).map(party) {
      let number = index.names.number(&address).unwrap().unwrap();
      for side in Side::BOTH {
        let wanted = transfers
          .iter()
          .filter(|it| side_of(it, side) == Some(address));
        let mut wanted: Vec<i128> = wanted.map(|it| it.sent.amount).collect();
        for is_up in [true, false] {
          let lines = walk(&index, side, number, 1000, is_up);
          let amounts: Vec<i128> = lines.iter().map(|line| line.amount).collect();
          assert_eq!(amounts, wanted);
          wanted.reverse();
        }
      }
    }
  }

  #[test]
  fn each_ledger_keeps_its_time() {
    let folder = Folder::create();
    let index = built(&folder, &[transfer(FIRST, 0, 0, 1, 1)], LAST, 5);
    for ledger in ledgers(&[], LAST) {
      assert_eq!(
        index.close_time(ledger.sequence).unwrap(),
        ledger.close_time
      );
    }
    assert!(index.close_time(FIRST - 1).is_err());
    assert!(index.close_time(LAST + 1).is_err());
  }

  #[tokio::test]
  async fn ledgers_that_do_not_belong_together_are_refused() {
    let good = ledgers(&[], LAST);
    let mut wrong_hash = good.clone();
    wrong_hash[3].previous_hash = [0; 32];
    let mut missing = good.clone();
    missing.remove(3);
    let short = good[..11].to_vec();
    for bad in [wrong_hash, missing, short] {
      let folder = Folder::create();
      let store = Store::open(room(&folder)).unwrap();
      let stream = iter(bad.into_iter().map(Ok));
      assert!(store.build(stream, FIRST, LAST).await.is_err());
      assert!(Manifest::load(folder.path()).unwrap().is_none());
    }
    // a second segment has to follow the first one
    let folder = Folder::create();
    let store = Store::open(room(&folder)).unwrap();
    let first = iter(good[..4].iter().cloned().map(Ok));
    let store = store.build(first, FIRST, FIRST + 3).await.unwrap();
    let gap = iter(good[5..].iter().cloned().map(Ok));
    assert!(store.build(gap, FIRST + 5, LAST).await.is_err());
  }

  #[test]
  fn every_changed_byte_is_noticed() {
    let folder = Folder::create();
    let transfers = [transfer(FIRST, 0, 0, 1, 1), transfer(FIRST + 4, 0, 1, 2, 7)];
    let index = built(&folder, &transfers, LAST, 6);
    let lock = std::path::Path::new("lock");
    for (name, bytes) in folder.files() {
      if name == lock || bytes.is_empty() {
        continue;
      }
      let path = folder.path().join(&name);
      for place in [0, bytes.len() / 2, bytes.len() - 1] {
        let mut damaged = bytes.clone();
        damaged[place] ^= 1;
        std::fs::write(&path, damaged).unwrap();
        let outcome = Index::open(folder.path()).and_then(|index| index.check_files(folder.path()));
        assert!(outcome.is_err(), "{} at {place}", name.display());
      }
      std::fs::write(&path, bytes).unwrap();
    }
    index.check_files(folder.path()).unwrap();
  }
}
