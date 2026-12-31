use std::fs::{File, OpenOptions};
use std::hash::{BuildHasher, Hash};
use std::ops::Range;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};

use foldhash::fast::RandomState;
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};
use crate::history::checksum::Checksum;
use crate::history::file::{at, seal_of, sync_folder_of};
use crate::history::model::{Address, Token};

/// Bytes of a page. It holds 124 addresses without a gap.
pub const PAGE_BYTES: u64 = 4096;
const PAGE: usize = 4096;
const PAGE_CONTENT: usize = PAGE - 4;

/// A name that a dictionary can hold. Every record has the same length and
/// never starts with 0, which marks an unused place.
pub trait Record: Clone + Eq + Hash {
  const BYTES: usize;

  fn write(&self, out: &mut Vec<u8>);

  fn read(record: &[u8]) -> Option<Self>;
}

/// Short ids for long names. The file only grows, by whole pages, so what a
/// finished chunk refers to never changes.
pub struct Dictionary<T: Record> {
  path: PathBuf,
  // None as long as nothing was saved
  file: Option<File>,
  pages: u32,
  // names that got an id but are not in the file yet
  added: Vec<T>,
  table: Table,
}

/// What a dictionary gained when it was saved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Growth {
  /// Length of the whole file afterwards.
  pub pages: u32,
  pub sha256: [u8; 32],
}

impl<T: Record> Dictionary<T> {
  /// Opens the first `pages` of a file. More can follow them when a build
  /// stopped before its chunk was complete; they are written over.
  pub fn open(path: PathBuf, pages: u32) -> Result<Self> {
    let mut dictionary = Self::without_ids(path, pages)?;
    dictionary.fill_table(dictionary.bound())?;
    Ok(dictionary)
  }

  // finds no id until its table is filled
  fn without_ids(path: PathBuf, pages: u32) -> Result<Self> {
    let file = (pages > 0).then(|| File::open(&path));
    let file = file.transpose().map_err(at(&path))?;
    Ok(Self {
      path,
      file,
      pages,
      added: Vec::new(),
      table: Table::for_names(0),
    })
  }

  // what is left at the end of a page stays empty
  fn per_page() -> u32 {
    let records = PAGE_CONTENT.checked_div(T::BYTES).unwrap_or(0);
    u32::try_from(records).unwrap_or(0)
  }

  // page of an id, and its place there
  fn page_of(id: u32) -> (u32, usize) {
    let page = id.checked_div(Self::per_page()).unwrap_or(0);
    let place = id.checked_rem(Self::per_page()).unwrap_or(0);
    (page, usize::try_from(place).unwrap_or(0))
  }

  /// Every id is below this number, also those of names not saved yet.
  pub fn bound(&self) -> u32 {
    let added = u32::try_from(self.added.len()).unwrap_or(u32::MAX);
    self.saved_bound().saturating_add(added)
  }

  /// The bound that these names will have on disk, where a page is always
  /// counted as full.
  pub fn page_bound(&self) -> u32 {
    let bound = self.bound().checked_next_multiple_of(Self::per_page());
    bound.unwrap_or(u32::MAX)
  }

  fn saved_bound(&self) -> u32 {
    self.pages.saturating_mul(Self::per_page())
  }

  fn fill_table(&mut self, names: u32) -> Result<()> {
    let mut table = Table::for_names(names);
    self.for_each(|id, name| table.insert(table.hash(&name), id))?;
    for (id, name) in (self.saved_bound()..).zip(&self.added) {
      table.insert(table.hash(name), id);
    }
    self.table = table;
    Ok(())
  }

  fn page(&self, page: u32) -> Result<Vec<u8>> {
    let mut bytes = vec![0; PAGE];
    let file = self.file.as_ref();
    file
      .ok_or_else(|| self.damaged("has no page"))?
      .read_exact_at(&mut bytes, page_start(page))
      .map_err(at(&self.path))?;
    let checksum = bytes.split_off(PAGE_CONTENT);
    if page_checksum(page, &bytes).to_le_bytes() != *checksum {
      return Err(self.damaged(&format!("has damage in page {page}")));
    }
    Ok(bytes)
  }

  fn damaged(&self, reason: &str) -> Error {
    Error::Damaged {
      path: self.path.clone(),
      reason: reason.to_owned(),
    }
  }

  fn parse(&self, record: &[u8]) -> Result<T> {
    T::read(record).ok_or_else(|| self.damaged("holds a name that cannot be read"))
  }

  pub fn id(&self, name: &T) -> Result<Option<u32>> {
    for id in self.table.candidates(self.table.hash(name)) {
      if self.get(id)? == *name {
        return Ok(Some(id));
      }
    }
    Ok(None)
  }

  pub fn id_or_add(&mut self, name: &T) -> Result<u32> {
    if let Some(id) = self.id(name)? {
      return Ok(id);
    }
    let id = self.bound();
    self.added.push(name.clone());
    if self.table.is_full() {
      // reads every name again, so it leaves room for as many more
      self.fill_table(self.bound().saturating_mul(2))?;
    } else {
      self.table.insert(self.table.hash(name), id);
    }
    Ok(id)
  }

  pub fn get(&self, id: u32) -> Result<T> {
    let place = id.checked_sub(self.saved_bound());
    if let Some(place) = place.and_then(|place| usize::try_from(place).ok()) {
      let added = self.added.get(place).cloned();
      return added.ok_or_else(|| self.damaged(&format!("has no id {id}")));
    }
    let page = self.page(Self::page_of(id).0)?;
    self.in_page(&page, id)
  }

  fn in_page(&self, page: &[u8], id: u32) -> Result<T> {
    let record = page
      .chunks_exact(T::BYTES)
      .nth(Self::page_of(id).1)
      .filter(|record| record.first() != Some(&0));
    self.parse(record.ok_or_else(|| self.damaged(&format!("has no id {id}")))?)
  }

  /// Hands out every saved name with its id.
  pub fn for_each(&self, mut work: impl FnMut(u32, T)) -> Result<()> {
    for page in 0..self.pages {
      let first = page.saturating_mul(Self::per_page());
      for (id, record) in (first..).zip(self.page(page)?.chunks_exact(T::BYTES)) {
        if record.first() != Some(&0) {
          work(id, self.parse(record)?);
        }
      }
    }
    Ok(())
  }

  /// Puts the added names on disk, starting with a new page.
  pub fn save(&mut self) -> Result<Growth> {
    let mut bytes = Vec::new();
    let per_page = usize::try_from(Self::per_page()).unwrap_or(0);
    for (page, names) in (self.pages..).zip(self.added.chunks(per_page.max(1))) {
      let mut content = Vec::with_capacity(PAGE);
      for name in names {
        name.write(&mut content);
      }
      content.resize(PAGE_CONTENT, 0);
      bytes.extend(&content);
      bytes.extend(page_checksum(page, &content).to_le_bytes());
    }
    let start = page_start(self.pages);
    let write = || {
      let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&self.path)?;
      file.set_len(start)?;
      file.write_all_at(&bytes, start)?;
      file.sync_all()?;
      Ok(file)
    };
    self.file = Some(write().map_err(at(&self.path))?);
    let added = u32::try_from(bytes.len() / PAGE).unwrap_or(u32::MAX);
    self.pages = self.pages.saturating_add(added);
    self.added.clear();
    Ok(Growth {
      pages: self.pages,
      sha256: Sha256::digest(&bytes).into(),
    })
  }
}

/// The three dictionaries that the files of a segment refer to.
pub struct Dictionaries {
  folder: PathBuf,
  pub addresses: Dictionary<Address>,
  pub tokens: Dictionary<Token>,
  pub functions: Dictionary<Function>,
}

impl Dictionaries {
  /// Opens them as they were after a chunk with these lengths in pages.
  pub fn open(folder: &Path, [addresses, tokens, functions]: [u32; 3]) -> Result<Self> {
    Ok(Self {
      folder: folder.to_owned(),
      addresses: Dictionary::open(folder.join("addresses"), addresses)?,
      tokens: Dictionary::open(folder.join("tokens"), tokens)?,
      functions: Dictionary::open(folder.join("functions"), functions)?,
    })
  }

  pub fn save(&mut self) -> Result<[Growth; 3]> {
    std::fs::create_dir_all(&self.folder).map_err(at(&self.folder))?;
    let growth = [
      self.addresses.save()?,
      self.tokens.save()?,
      self.functions.save()?,
    ];
    sync_folder_of(&self.addresses.path)?;
    Ok(growth)
  }

  /// What they gained between two lengths in pages, as `save` tells it.
  pub fn growth(folder: &Path, before: [u32; 3], after: [u32; 3]) -> Result<[Growth; 3]> {
    let [addresses, tokens, functions] = before;
    let [addresses_after, tokens_after, functions_after] = after;
    Ok([
      gained(&folder.join("addresses"), addresses..addresses_after)?,
      gained(&folder.join("tokens"), tokens..tokens_after)?,
      gained(&folder.join("functions"), functions..functions_after)?,
    ])
  }
}

/// Tells the names of ids and nothing else. To find the id of a name takes a
/// table of all of them, which costs half a gigabyte for 60 million.
pub struct Names {
  addresses: Dictionary<Address>,
  functions: Dictionary<Function>,
}

impl Names {
  /// Takes the lengths that `Dictionaries::open` takes.
  pub fn open(folder: &Path, [addresses, _, functions]: [u32; 3]) -> Result<Self> {
    Ok(Self {
      addresses: Dictionary::without_ids(folder.join("addresses"), addresses)?,
      functions: Dictionary::without_ids(folder.join("functions"), functions)?,
    })
  }

  pub fn address(&self, id: u32) -> Result<Address> {
    self.addresses.get(id)
  }

  pub fn function(&self, id: u32) -> Result<Function> {
    self.functions.get(id)
  }
}

fn gained(path: &Path, pages: Range<u32>) -> Result<Growth> {
  let start = page_start(pages.start);
  let bytes = page_start(pages.end).saturating_sub(start);
  let seal = seal_of(path, start, bytes)?;
  if seal.bytes != bytes {
    return Err(Error::Damaged {
      path: path.to_owned(),
      reason: format!("has less than {} pages", pages.end),
    });
  }
  Ok(Growth {
    pages: pages.end,
    sha256: seal.sha256,
  })
}

fn page_start(page: u32) -> u64 {
  u64::from(page).saturating_mul(PAGE_BYTES)
}

fn page_checksum(page: u32, content: &[u8]) -> u32 {
  let Checksum(sum) = Checksum::default().with(&page.to_le_bytes()).with(content);
  sum
}

// Finds ids by the hash of their name. It holds one byte of the hash and no
// name, because 30 million names would take a gigabyte.
struct Table {
  hasher: RandomState,
  tags: Vec<u8>,
  ids: Vec<u32>,
  used: usize,
}

const EMPTY: u8 = 0;

impl Table {
  fn for_names(names: u32) -> Self {
    let names = usize::try_from(names).unwrap_or(0);
    let size = names.saturating_add(names / 2).max(1024);
    Self {
      hasher: RandomState::default(),
      tags: vec![EMPTY; size],
      ids: vec![0; size],
      used: 0,
    }
  }

  fn hash(&self, name: &impl Hash) -> u64 {
    self.hasher.hash_one(name)
  }

  fn is_full(&self) -> bool {
    self.used.saturating_mul(4) >= self.tags.len().saturating_mul(3)
  }

  // every place from the hash on, once around
  fn places(&self, hash: u64) -> impl Iterator<Item = usize> {
    let size = self.tags.len();
    let start = usize::try_from(hash >> 8).unwrap_or(0).checked_rem(size);
    let start = start.unwrap_or(0);
    (start..size).chain(0..start)
  }

  fn insert(&mut self, hash: u64, id: u32) {
    let free = self
      .places(hash)
      .find(|place| self.tags.get(*place) == Some(&EMPTY));
    if let Some(place) = free
      && let (Some(tag), Some(slot)) = (self.tags.get_mut(place), self.ids.get_mut(place))
    {
      *tag = tag_of(hash);
      *slot = id;
      self.used = self.used.saturating_add(1);
    }
  }

  fn candidates(&self, hash: u64) -> impl Iterator<Item = u32> {
    let tag = tag_of(hash);
    self
      .places(hash)
      .map(|place| (self.tags.get(place), self.ids.get(place)))
      .take_while(|(tag, _)| *tag != Some(&EMPTY))
      .filter(move |(known, _)| *known == Some(&tag))
      .filter_map(|(_, id)| id.copied())
  }
}

fn tag_of(hash: u64) -> u8 {
  let [tag, ..] = hash.to_le_bytes();
  tag.max(1)
}

impl Record for Address {
  const BYTES: usize = 33;

  fn write(&self, out: &mut Vec<u8>) {
    let (kind, id) = match self {
      Self::Account(id) => (1, id),
      Self::Contract(id) => (2, id),
      Self::Pool(id) => (3, id),
    };
    out.push(kind);
    out.extend(id);
  }

  fn read(record: &[u8]) -> Option<Self> {
    let (kind, id) = record.split_first()?;
    let id = id.try_into().ok()?;
    match kind {
      1 => Some(Self::Account(id)),
      2 => Some(Self::Contract(id)),
      3 => Some(Self::Pool(id)),
      _ => None,
    }
  }
}

impl Record for Token {
  const BYTES: usize = 45;

  fn write(&self, out: &mut Vec<u8>) {
    let end = out.len().saturating_add(Self::BYTES);
    match self {
      Self::Native => out.push(1),
      Self::Credit4 { code, issuer } => {
        out.push(2);
        out.extend(issuer);
        out.extend(code);
      }
      Self::Credit12 { code, issuer } => {
        out.push(3);
        out.extend(issuer);
        out.extend(code);
      }
      Self::Contract(id) => {
        out.push(4);
        out.extend(id);
      }
    }
    out.resize(end, 0);
  }

  fn read(record: &[u8]) -> Option<Self> {
    let (kind, rest) = record.split_first()?;
    let id = *rest.first_chunk()?;
    let code = rest.get(32..)?;
    match kind {
      1 => Some(Self::Native),
      2 => Some(Self::Credit4 {
        code: *code.first_chunk()?,
        issuer: id,
      }),
      3 => Some(Self::Credit12 {
        code: *code.first_chunk()?,
        issuer: id,
      }),
      4 => Some(Self::Contract(id)),
      _ => None,
    }
  }
}

/// Name of a contract function: any bytes, 32 at most.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Function(pub Vec<u8>);

impl Record for Function {
  const BYTES: usize = 33;

  fn write(&self, out: &mut Vec<u8>) {
    let end = out.len().saturating_add(Self::BYTES);
    // one more than the length, because an empty name is a name too
    out.push(u8::try_from(self.0.len()).unwrap_or(0).saturating_add(1));
    out.extend(&self.0);
    out.resize(end, 0);
  }

  fn read(record: &[u8]) -> Option<Self> {
    let (length, name) = record.split_first()?;
    let length = usize::from(length.checked_sub(1)?);
    Some(Self(name.get(..length)?.to_vec()))
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;

  fn address() -> impl Strategy<Value = Address> {
    prop_oneof![
      any::<[u8; 32]>().prop_map(Address::Account),
      any::<[u8; 32]>().prop_map(Address::Contract),
      any::<[u8; 32]>().prop_map(Address::Pool),
    ]
  }

  fn token() -> impl Strategy<Value = Token> {
    prop_oneof![
      Just(Token::Native),
      any::<([u8; 4], [u8; 32])>().prop_map(|(code, issuer)| Token::Credit4 { code, issuer }),
      any::<([u8; 12], [u8; 32])>().prop_map(|(code, issuer)| Token::Credit12 { code, issuer }),
      any::<[u8; 32]>().prop_map(Token::Contract),
    ]
  }

  fn survives<T: Record + std::fmt::Debug>(name: &T) {
    let mut record = Vec::new();
    name.write(&mut record);
    assert_eq!(record.len(), T::BYTES);
    assert_ne!(record.first(), Some(&0));
    assert_eq!(T::read(&record).as_ref(), Some(name));
  }

  proptest! {
    #[test]
    fn every_name_survives_its_record(
      address in address(),
      token in token(),
      function in prop::collection::vec(any::<u8>(), 0..=32),
    ) {
      survives(&address);
      survives(&token);
      survives(&Function(function));
    }

    #[test]
    fn unknown_records_are_refused(record in prop::collection::vec(any::<u8>(), 0..50)) {
      let known = |kinds: std::ops::RangeInclusive<u8>| record.first().is_some_and(|kind| kinds.contains(kind));
      prop_assert_eq!(Address::read(&record).is_some(), record.len() == 33 && known(1..=3));
      Token::read(&record);
      Function::read(&record);
    }
  }

  fn numbered(number: u32) -> Address {
    let mut id = [0; 32];
    id[..4].copy_from_slice(&number.to_le_bytes());
    Address::Account(id)
  }

  #[test]
  fn ids_stay_the_same_when_the_file_is_opened_again() {
    let folder = Folder::create();
    let path = folder.path().join("addresses");
    let mut dictionary = Dictionary::open(path.clone(), 0).unwrap();
    let first: Vec<u32> = (0..3000)
      .map(|number| dictionary.id_or_add(&numbered(number)).unwrap())
      .collect();
    let growth = dictionary.save().unwrap();
    assert_eq!(growth.pages, 25);
    let later = dictionary.id_or_add(&numbered(9999)).unwrap();
    assert_eq!(dictionary.id_or_add(&numbered(77)).unwrap(), first[77]);
    assert_eq!(dictionary.get(later).unwrap(), numbered(9999));
    dictionary.save().unwrap();

    let mut again = Dictionary::<Address>::open(path, 26).unwrap();
    assert_eq!(again.id(&numbered(9999)).unwrap(), Some(later));
    assert_eq!(again.id(&numbered(5000)).unwrap(), None);
    let mut names = Vec::new();
    again.for_each(|id, name| names.push((id, name))).unwrap();
    names.retain(|(id, _)| *id != later);
    let wanted: Vec<_> = first.iter().copied().zip((0..).map(numbered)).collect();
    assert_eq!(names, wanted);
    assert_eq!(again.id_or_add(&numbered(2999)).unwrap(), first[2999]);
  }

  #[test]
  fn a_table_has_the_room_that_its_names_need() {
    let folder = Folder::create();
    let path = folder.path().join("addresses");
    let mut dictionary = Dictionary::open(path.clone(), 0).unwrap();
    let mut sizes = Vec::new();
    for number in 0..3000 {
      dictionary.id_or_add(&numbered(number)).unwrap();
      sizes.push(dictionary.table.tags.len());
    }
    sizes.dedup();
    assert_eq!(sizes, [1024, 2307, 5196]);
    dictionary.save().unwrap();
    let again = Dictionary::<Address>::open(path, 25).unwrap();
    assert_eq!(again.table.tags.len(), 4650);
  }

  #[test]
  fn what_an_unfinished_build_left_is_written_over() {
    let folder = Folder::create();
    let path = folder.path().join("addresses");
    let mut dictionary = Dictionary::open(path.clone(), 0).unwrap();
    dictionary.id_or_add(&numbered(1)).unwrap();
    dictionary.save().unwrap();
    let whole = std::fs::read(&path).unwrap();
    for number in 2..900 {
      dictionary.id_or_add(&numbered(number)).unwrap();
    }
    dictionary.save().unwrap();

    let mut again = Dictionary::<Address>::open(path.clone(), 1).unwrap();
    assert_eq!(again.id(&numbered(2)).unwrap(), None);
    again.save().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), whole);
  }

  #[test]
  fn a_changed_byte_or_a_cut_file_is_an_error() {
    let folder = Folder::create();
    let path = folder.path().join("addresses");
    let mut dictionary = Dictionary::open(path.clone(), 0).unwrap();
    for number in 0..200 {
      dictionary.id_or_add(&numbered(number)).unwrap();
    }
    dictionary.save().unwrap();
    let whole = std::fs::read(&path).unwrap();
    for place in [0, 40, 4091, 4095, 8191] {
      let mut bytes = whole.clone();
      bytes[place] ^= 1;
      std::fs::write(&path, bytes).unwrap();
      assert!(Dictionary::<Address>::open(path.clone(), 2).is_err());
    }
    std::fs::write(&path, &whole[..5000]).unwrap();
    assert!(Dictionary::<Address>::open(path.clone(), 2).is_err());
    assert!(Dictionary::<Address>::open(path, 1).is_ok());
  }
}
