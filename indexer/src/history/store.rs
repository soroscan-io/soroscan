use std::collections::BTreeSet;
use std::fs::File;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::error::{Error, Result};
use crate::history::check::{Expected, check};
use crate::history::chunk::{Chunk, Finished};
use crate::history::compare::compare;
use crate::history::dictionary::Dictionaries;
use crate::history::file::{at, sync_folder_of};
use crate::history::manifest::{Manifest, Segment, segment_folder};
use crate::history::room::Room;
use crate::history::{merge, segment};

/// The files of an index while it grows. Whatever moment it stops at, the
/// manifest names only segments that were complete and read back.
pub struct Store {
  room: Room,
  manifest: Manifest,
  // those that all segments share, open since the first chunk that was added
  names: Option<Dictionaries>,
  // held for as long as the store lives, so that no second one can open
  _lock: Lock,
}

impl Store {
  /// `separate` gives every segment dictionaries of its own.
  pub fn open(room: Room, separate: bool) -> Result<Self> {
    let folder = room.folder.as_path();
    std::fs::create_dir_all(folder).map_err(at(folder))?;
    let lock = lock(folder)?;
    let manifest = Manifest::load(folder)?;
    if let Some(manifest) = &manifest {
      let removed = remove_leftovers(folder, manifest)?;
      if removed > 0 {
        eprintln!("history: removed {removed} folders that a stop had left");
      }
    }
    let manifest = manifest.unwrap_or_else(|| Manifest::new(separate));
    if manifest.separate != separate {
      let reason = "an index keeps the way it was started: with --separate or without";
      return Err(Error::Usage(reason.to_owned()));
    }
    Ok(Self {
      room,
      manifest,
      names: None,
      _lock: lock,
    })
  }

  /// Opens an index that is there and whose segments can be merged.
  pub fn open_shared(room: Room) -> Result<Self> {
    if Manifest::existing(&room.folder)?.separate {
      let reason = "this index was built with --separate; its segments have names of their own and cannot be merged";
      return Err(Error::Usage(reason.to_owned()));
    }
    Self::open(room, false)
  }

  pub fn manifest(&self) -> &Manifest {
    &self.manifest
  }

  pub fn room(&self) -> &Room {
    &self.room
  }

  /// Writes a chunk, reads it back and then names it in the manifest. The
  /// store is gone after an error, because its names can be ahead of the
  /// manifest then.
  pub fn add(mut self, chunk: Chunk, mut segment: Segment) -> Result<Self> {
    self.room.check()?;
    let started = Instant::now();
    let folder = segment.folder(&self.room.folder);
    // a build that stopped can have left half a segment
    if folder.exists() {
      std::fs::remove_dir_all(&folder).map_err(at(&folder))?;
    }
    std::fs::create_dir_all(&folder).map_err(at(&folder))?;
    let mut names = match self.names.take() {
      Some(names) => names,
      None => self.open_names(&folder)?,
    };
    seal(chunk, &folder, &mut names, &mut segment)?;
    if !self.manifest.separate {
      self.names = Some(names);
    }
    let summary = segment.summary();
    self.manifest.add(segment);
    self.manifest.save(&self.room.folder)?;
    let elapsed = started.elapsed();
    eprintln!("history: {summary}, written and checked in {elapsed:.0?}");
    Ok(self)
  }

  fn open_names(&self, segment: &Path) -> Result<Dictionaries> {
    let last = self.manifest.segments.last();
    let last = last.filter(|_| !self.manifest.separate);
    let folder = self.manifest.names_folder(&self.room.folder, segment);
    Dictionaries::open(&folder, last.map_or([0; 3], Segment::pages))
  }

  /// Puts one segment in the place of several that follow each other. Those
  /// go only after the new one was read back, compared with them and named in
  /// the manifest. After an error the index holds them as before, and the
  /// store is gone.
  pub fn merge(mut self, group: Range<usize>) -> Result<Self> {
    // no name changes, and the merge needs the memory
    self.names = None;
    let merged = self.replace(group);
    if merged.is_err() {
      let index = self.room.folder.as_path();
      let manifest = Manifest::existing(index);
      // when this fails too, the next start does it
      let _ = manifest.and_then(|manifest| remove_leftovers(index, &manifest));
    }
    merged.map(|()| self)
  }

  fn replace(&mut self, group: Range<usize>) -> Result<()> {
    let started = Instant::now();
    let index = self.room.folder.as_path();
    let before = group.start.checked_sub(1);
    let before = before.and_then(|place| self.manifest.segments.get(place));
    let sources = self.manifest.segments.get(group).unwrap_or_default();
    let bytes = sources.iter().map(Segment::bytes);
    self.room.check_for(bytes.fold(0, u64::saturating_add))?;
    let segment = merged(index, before.map_or([0; 3], Segment::pages), sources)?;
    let (summary, count) = (segment.summary(), sources.len());
    self.manifest.replace(segment);
    self.manifest.save(index)?;
    remove_leftovers(index, &self.manifest)?;
    let elapsed = started.elapsed();
    eprintln!("history: {summary}, merged from {count} and compared in {elapsed:.0?}");
    Ok(())
  }
}

// writes one segment that says what all sources say, and reads it back
fn merged(index: &Path, pages_before: [u32; 3], sources: &[Segment]) -> Result<Segment> {
  let segment = Segment::joined(sources);
  let mut segment =
    segment.ok_or_else(|| Error::Unexpected("there is nothing to merge".to_owned()))?;
  let mut pages = pages_before;
  for source in sources {
    source.check_files(index)?;
    source.check_names(&index.join("names"), pages)?;
    pages = source.pages();
  }
  let folder = segment.folder(index);
  std::fs::create_dir(&folder).map_err(at(&folder))?;
  segment.set_names(Dictionaries::growth(
    &index.join("names"),
    pages_before,
    pages,
  )?);
  segment.set_files(merge::write(index, sources, &folder)?);
  segment.count_names(compare(index, &segment, sources)?);
  sync_folder_of(&folder)?;
  Ok(segment)
}

// Removes segments that the manifest on disk does not name, and tells how
// many. Nothing goes when one that it names is missing, because then it can be
// the manifest that is wrong.
fn remove_leftovers(index: &Path, manifest: &Manifest) -> Result<usize> {
  let segments = manifest.segments.iter();
  let named: BTreeSet<PathBuf> = segments.map(|segment| segment.folder(index)).collect();
  if let Some(missing) = named.iter().find(|folder| !folder.is_dir()) {
    return Err(Error::Damaged {
      path: missing.clone(),
      reason: "stands in the manifest but is not there".to_owned(),
    });
  }
  let mut leftovers = Vec::new();
  for entry in std::fs::read_dir(index).map_err(at(index))? {
    let entry = entry.map_err(at(index))?;
    let path = entry.path();
    let is_folder = entry.file_type().map_err(at(&path))?.is_dir();
    if is_folder && is_named_like_a_segment(index, &path) && !named.contains(&path) {
      leftovers.push(path);
    }
  }
  if let Some(leftover) = leftovers.first() {
    // a manifest that is not safe yet could still turn back into the old one
    sync_folder_of(leftover)?;
  }
  for folder in &leftovers {
    std::fs::remove_dir_all(folder).map_err(at(folder))?;
  }
  Ok(leftovers.len())
}

fn is_named_like_a_segment(index: &Path, path: &Path) -> bool {
  let name = path.file_name().and_then(|name| name.to_str());
  let ends = name.and_then(|name| name.split_once('-'));
  let ends = ends.and_then(|(first, last)| Some((first.parse().ok()?, last.parse().ok()?)));
  ends.is_some_and(|(first, last)| segment_folder(index, first, last) == path)
}

pub(crate) struct Lock(File);

impl Drop for Lock {
  // a process that is just starting can hold a copy of the file, and closing
  // ours alone would leave the index locked until then
  fn drop(&mut self) {
    let _ = self.0.unlock();
  }
}

pub(crate) fn lock(folder: &Path) -> Result<Lock> {
  let path = folder.join("lock");
  let file = File::create(&path).map_err(at(&path))?;
  file.try_lock().map_err(|_| Error::Damaged {
    path: folder.to_owned(),
    reason: "is in use by another build".to_owned(),
  })?;
  Ok(Lock(file))
}

fn seal(
  chunk: Chunk,
  folder: &Path,
  names: &mut Dictionaries,
  segment: &mut Segment,
) -> Result<()> {
  let (content, digests) = chunk.finish(names)?;
  segment.set_names(names.save()?);
  segment.set_files(segment::write(folder, &content)?);
  // the check needs little of the content, so the rest makes room for it
  let Finished {
    first_ledger,
    figures,
    hashes,
    counts,
    ..
  } = content;
  segment.counts = counts;
  let expected = Expected {
    first_ledger,
    figures: &figures,
    hashes: &hashes,
    lives: segment.counts.lives,
    digests: &digests,
  };
  check(folder, names, &expected)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::blocks::Part;
  use crate::history::chain::Link;
  use crate::history::check::tests::change;
  use crate::history::days::DaysReader;
  use crate::history::dump::day_of;
  use crate::history::file::tests::Folder;
  use crate::history::flows::Flow;
  use crate::history::index::Index;
  use crate::history::ledger::LedgerFacts;
  use crate::history::manifest::tests::set_format;
  use crate::history::model::{Address, Listing, Token};
  use crate::history::sample::{
    addresses, chunk_of, ledgers, reopened, some_ledgers, store, transaction_of, with_failures,
    without_lives,
  };
  use proptest::prelude::*;
  use std::collections::BTreeMap;

  fn open(folder: &Folder, keep_free: Option<u32>, separate: bool) -> Result<Store> {
    let folder = folder.path().to_owned();
    Store::open(Room { folder, keep_free }, separate)
  }

  #[test]
  fn a_stop_just_before_the_end_changes_no_byte_of_the_next_attempt() {
    let ledgers = some_ledgers();
    let (first, second) = ledgers.split_at(ledgers.len() / 2);
    for separate in [false, true] {
      let whole = Folder::create();
      store(whole.path(), &[first, second], separate);

      let stopped = Folder::create();
      let manifest = stopped.path().join("manifest.json");
      store(stopped.path(), &[first], separate);
      let before = std::fs::read(&manifest).unwrap();
      store(stopped.path(), &[second], separate);
      assert_eq!(stopped.files(), whole.files());

      std::fs::write(&manifest, before).unwrap();
      let ends = [&second[0], &second[second.len() - 1]].map(Link::from);
      let folder = Segment::new(ends[0], ends[1]).folder(stopped.path());
      std::fs::write(folder.join("rows.tmp"), b"half a file").unwrap();
      store(stopped.path(), &[second], separate);
      assert_eq!(stopped.files(), whole.files());
    }
  }

  #[test]
  fn an_index_of_format_3_goes_on_to_the_same_bytes() {
    let mut ledgers = some_ledgers();
    let half = ledgers.len() / 2;
    let (first, second) = ledgers.split_at_mut(half);
    for ledger in &mut *first {
      without_lives(ledger);
    }
    let (one, other) = first.split_at(half / 2);
    for (separate, is_merged) in [(false, false), (true, false), (false, true)] {
      let [old, new] = [3, 4].map(|format| {
        let folder = Folder::create();
        store(folder.path(), &[one, other], separate);
        set_format(folder.path(), format);
        folder
      });
      let before = old.files();
      assert_ne!(before, new.files());
      Index::open(old.path()).unwrap();
      assert_eq!(before, old.files());
      for folder in [&old, &new] {
        if is_merged {
          reopened(folder.path()).merge(0..2).unwrap();
        } else {
          store(folder.path(), &[second], separate);
        }
      }
      assert_eq!(old.files(), new.files());
    }
  }

  // the simplest way to add them up
  fn flows_of(address: &Address, ledgers: &[LedgerFacts]) -> BTreeMap<(Token, u32), Flow> {
    let mut flows: BTreeMap<(Token, u32), Flow> = BTreeMap::new();
    for ledger in ledgers {
      let own = ledger.flows.iter().filter(|((who, _), _)| who == address);
      for ((_, token), flow) in own {
        let key = (*token, day_of(ledger.close_time));
        flows.entry(key).or_default().merge(flow);
      }
    }
    flows
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(8))]
    #[test]
    fn the_flows_of_an_address_are_found_by_its_name(
      ledgers in ledgers(),
      separate in any::<bool>(),
    ) {
      let (first, second) = ledgers.split_at(ledgers.len() / 2);
      let folder = Folder::create();
      store(folder.path(), &[first, second], separate);
      let manifest = Manifest::load(folder.path()).unwrap().unwrap();
      for (segment, ledgers) in manifest.segments.iter().zip([first, second]) {
        let files = segment.folder(folder.path());
        let names = manifest.names_folder(folder.path(), &files);
        let names = Dictionaries::open(&names, segment.pages()).unwrap();
        let days = DaysReader::open(&files, segment.first_ledger).unwrap();
        for address in addresses() {
          let id = names.addresses.id(&address).unwrap();
          let found = id.map_or(Vec::new(), |id| days.flows(id).unwrap());
          let found = found.into_iter().map(|(key, flow)| {
            ((names.tokens.get(key.token).unwrap(), key.day), flow)
          });
          prop_assert_eq!(BTreeMap::from_iter(found), flows_of(&address, ledgers));
        }
      }
    }
  }

  #[test]
  fn an_index_is_open_once_and_keeps_its_way() {
    let folder = Folder::create();
    let store = open(&folder, None, true).unwrap();
    assert!(open(&folder, None, true).is_err());
    store.manifest().save(folder.path()).unwrap();
    drop(store);
    assert!(open(&folder, None, false).is_err());
    assert!(open(&folder, None, true).is_ok());
  }

  #[test]
  fn a_copy_of_the_file_does_not_keep_the_lock() {
    let folder = Folder::create();
    let held = lock(folder.path()).unwrap();
    let copy = held.0.try_clone().unwrap();
    assert!(lock(folder.path()).is_err());
    drop(held);
    assert!(lock(folder.path()).is_ok());
    drop(copy);
  }

  #[test]
  fn without_room_a_segment_leaves_no_trace() {
    let ledgers = some_ledgers();
    let (first, second) = ledgers.split_at(ledgers.len() / 2);
    let folder = Folder::create();
    store(folder.path(), &[first], false);
    let before = folder.files();
    let ends = [&second[0], &second[second.len() - 1]].map(Link::from);
    let segment = Segment::new(ends[0], ends[1]);
    let full = open(&folder, Some(u32::MAX), false).unwrap();
    let added = full.add(chunk_of(second), segment);
    assert!(matches!(added, Err(Error::NoRoom { .. })));
    assert_eq!(folder.files(), before);
  }

  // an index of three segments
  fn three_segments() -> Folder {
    three_segments_of(&with_failures(some_ledgers()))
  }

  fn three_segments_of(ledgers: &[LedgerFacts]) -> Folder {
    let (first, others) = ledgers.split_at(ledgers.len() / 3);
    let (second, third) = others.split_at(others.len() / 2);
    let folder = Folder::create();
    store(folder.path(), &[first, second, third], false);
    folder
  }

  fn merge_what_is_left(folder: &Folder) {
    let store = reopened(folder.path());
    let segments = store.manifest().segments.len();
    if segments > 1 {
      store.merge(0..segments).unwrap();
    }
  }

  #[test]
  fn a_merge_that_stopped_comes_out_the_same() {
    let folder = three_segments();
    let sources = folder.files();
    merge_what_is_left(&folder);
    let merged = folder.files();
    let new: Vec<_> = merged
      .iter()
      .filter(|(name, _)| !sources.contains_key(*name))
      .collect();
    let old: Vec<_> = sources
      .keys()
      .filter(|name| !merged.contains_key(*name))
      .collect();
    assert_eq!(
      (new.len(), old.len()),
      (Part::ALL.len(), 3 * Part::ALL.len())
    );

    for written in 0..=new.len() {
      let stopped = Folder::create();
      stopped.write(&sources);
      let (whole, rest) = new.split_at(written);
      stopped.write(
        &whole
          .iter()
          .map(|(name, bytes)| ((*name).clone(), (*bytes).clone()))
          .collect(),
      );
      if let Some((name, bytes)) = rest.first() {
        let half = bytes[..bytes.len() / 2].to_vec();
        stopped.write(&BTreeMap::from([(name.with_added_extension("tmp"), half)]));
      }
      merge_what_is_left(&stopped);
      assert!(stopped.files() == merged, "{written} files were written");
    }
    for deleted in 0..=old.len() {
      let stopped = Folder::create();
      stopped.write(&sources);
      stopped.write(&merged);
      for name in &old[..deleted] {
        std::fs::remove_file(stopped.path().join(name)).unwrap();
      }
      merge_what_is_left(&stopped);
      assert!(stopped.files() == merged, "{deleted} files were deleted");
    }
  }

  #[test]
  fn damage_in_a_source_stops_a_merge_and_nothing_changes() {
    let folder = three_segments();
    let files = folder.files();
    let known = |name: &PathBuf| !name.starts_with("lock") && !name.starts_with("manifest.json");
    let sources: Vec<_> = files.iter().filter(|(name, _)| known(name)).collect();
    assert_eq!(sources.len(), 3 * Part::ALL.len() + 3);
    for (name, whole) in sources {
      let path = folder.path().join(name);
      let mut changed = whole.clone();
      changed[whole.len() / 2] ^= 1;
      std::fs::write(&path, changed).unwrap();
      let before = folder.files();
      assert!(
        reopened(folder.path()).merge(0..3).is_err(),
        "{}",
        path.display()
      );
      assert!(folder.files() == before);

      std::fs::remove_file(&path).unwrap();
      let before = folder.files();
      assert!(
        reopened(folder.path()).merge(0..3).is_err(),
        "{}",
        path.display()
      );
      assert!(folder.files() == before);
      std::fs::write(&path, whole).unwrap();
    }
    merge_what_is_left(&folder);
  }

  #[test]
  fn a_whole_file_that_says_something_else_stops_a_merge() {
    let ledgers = with_failures(some_ledgers());
    let folder = three_segments_of(&ledgers);
    let files = folder.files();
    for part in Part::ALL {
      let mut others = ledgers.clone();
      change(part, &mut others);
      let others = three_segments_of(&others).files();
      let is_other = |name: &&PathBuf| {
        name.ends_with(part.name()) && !name.starts_with("names") && files[*name] != others[*name]
      };
      let name = files.keys().find(is_other).unwrap();
      folder.write(&BTreeMap::from([(name.clone(), others[name].clone())]));
      let before = folder.files();
      let merged = reopened(folder.path()).merge(0..3).map(drop);
      let error = merged.unwrap_err().to_string();
      assert!(error.contains("not the file that the manifest"), "{error}");
      assert!(folder.files() == before);
      folder.write(&files);
    }
    merge_what_is_left(&folder);
  }

  #[test]
  fn the_sources_stay_until_the_manifest_names_the_new_segment() {
    let folder = three_segments();
    let blocked = folder.path().join("manifest.json.tmp");
    std::fs::create_dir(&blocked).unwrap();
    let before = folder.files();
    assert!(reopened(folder.path()).merge(0..3).is_err());
    assert!(folder.files() == before);
    std::fs::remove_dir(&blocked).unwrap();
    merge_what_is_left(&folder);
  }

  #[test]
  fn a_source_whose_files_do_not_fit_together_is_not_merged() {
    let accounts = [1, 2].map(|number| Address::Account([number; 32]));
    let index = |last: Address| {
      let mut ledgers = some_ledgers();
      let mut first = transaction_of(accounts[0], Listing::Always);
      first.accounts = accounts.to_vec();
      ledgers[0].transactions = vec![first];
      ledgers[1].transactions = vec![transaction_of(last, Listing::Always)];
      let folder = Folder::create();
      store(folder.path(), &[&ledgers[..1], &ledgers[1..2]], false);
      folder
    };
    let folders = accounts.map(index);
    let [mut manifest, wrong] = folders
      .each_ref()
      .map(|folder| Manifest::existing(folder.path()).unwrap());
    // every hash is right, but the list names an account that is not in the row
    let [to, from] = folders
      .each_ref()
      .map(|folder| wrong.segments[1].folder(folder.path()).join("rows"));
    std::fs::copy(from, to).unwrap();
    let rows = wrong.segments[1].files["rows"].clone();
    manifest.segments[1].files.insert("rows".to_owned(), rows);
    let [folder, _] = folders;
    manifest.save(folder.path()).unwrap();
    let before = folder.files();
    let error = reopened(folder.path())
      .merge(0..2)
      .map(drop)
      .unwrap_err()
      .to_string();
    assert!(
      error.contains("does not say what its sources say"),
      "{error}"
    );
    assert!(folder.files() == before);
  }

  #[test]
  fn segments_with_a_gap_between_them_are_not_merged() {
    let ledgers = some_ledgers();
    let third = ledgers.len() / 3;
    let folder = Folder::create();
    let parts = [&ledgers[..third], &ledgers[2 * third..]];
    store(folder.path(), &parts, false);
    let before = folder.files();
    assert!(reopened(folder.path()).merge(0..2).is_err());
    assert!(folder.files() == before);
  }

  #[test]
  fn only_folders_of_its_own_are_removed() {
    let folder = three_segments();
    let before = folder.files();
    let others = [
      "2-5",
      "0000000002-0000000005.old",
      "backup/0000000002-0000000005",
      "0000000002-9999999999",
      "0000000002_0000000005",
    ];
    let file = |name: &str| (PathBuf::from(name), b"kept".to_vec());
    let kept = others.map(|name| file(&format!("{name}/rows")));
    let kept = BTreeMap::from_iter(kept.into_iter().chain([file("0000000002-0000000009")]));
    folder.write(&kept);
    folder.write(&BTreeMap::from([
      file("0000000002-0000000005/rows"),
      file("0000000006-0000000007/a/b"),
    ]));
    drop(reopened(folder.path()));
    let mut wanted = before;
    wanted.extend(kept);
    assert_eq!(
      folder.files().keys().collect::<Vec<_>>(),
      wanted.keys().collect::<Vec<_>>()
    );
    assert!(folder.files() == wanted);
  }

  #[test]
  fn nothing_is_removed_when_the_manifest_can_be_the_wrong_one() {
    let folder = three_segments();
    let manifest = folder.path().join("manifest.json");
    let old = std::fs::read(&manifest).unwrap();
    merge_what_is_left(&folder);
    // somebody puts an old manifest back, or none at all
    std::fs::write(&manifest, old).unwrap();
    let before = folder.files();
    let error = open(&folder, None, false)
      .map(drop)
      .unwrap_err()
      .to_string();
    assert!(error.contains("is not there"), "{error}");
    assert!(folder.files() == before);
    std::fs::remove_file(&manifest).unwrap();
    let before = folder.files();
    drop(open(&folder, None, false).unwrap());
    assert!(folder.files() == before);
  }

  #[test]
  fn only_an_index_with_shared_names_and_enough_room_is_merged() {
    let room = |folder: &Folder, keep_free| Room {
      folder: folder.path().to_owned(),
      keep_free,
    };
    let folder = Folder::create();
    let error = Store::open_shared(room(&folder, None))
      .map(drop)
      .unwrap_err()
      .to_string();
    assert!(error.contains("holds no index"), "{error}");
    assert!(folder.files().is_empty());

    let ledgers = some_ledgers();
    store(folder.path(), &[&ledgers], true);
    let error = Store::open_shared(room(&folder, None))
      .map(drop)
      .unwrap_err()
      .to_string();
    assert!(error.contains("cannot be merged"), "{error}");

    let folder = three_segments();
    let before = folder.files();
    let store = Store::open_shared(room(&folder, Some(u32::MAX))).unwrap();
    assert!(matches!(store.merge(0..3), Err(Error::NoRoom { .. })));
    assert!(folder.files() == before);
  }
}
