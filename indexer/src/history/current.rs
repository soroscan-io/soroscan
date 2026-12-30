use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use thiserror::Error;
use tokio::sync::{Semaphore, watch};
use tokio::task::spawn_blocking;
use tokio::time::{sleep, timeout};

use crate::error::{Error, Result};
use crate::history::index::Index;
use crate::history::manifest::Manifest;

const BETWEEN_LOOKS: Duration = Duration::from_secs(60);

// more at once would only wait for each other and for the disk
const READERS: usize = 4;
const PATIENCE: Duration = Duration::from_secs(5);

/// Why a question has no answer at this moment.
#[derive(Debug, Error)]
pub enum Unanswered {
  #[error("the history is not open yet")]
  NotOpen,
  #[error("too many questions at once")]
  Busy,
  #[error("{0}")]
  Failed(#[from] Error),
}

/// An index that answers while other programs add to it and merge it.
pub struct Current {
  folder: PathBuf,
  index: watch::Sender<Option<Arc<Index>>>,
  readers: Arc<Semaphore>,
}

impl Current {
  pub fn new(folder: PathBuf) -> Self {
    Self {
      folder,
      index: watch::Sender::new(None),
      readers: Arc::new(Semaphore::new(READERS)),
    }
  }

  /// Opens the index, and from then on every newer one. Runs until the caller
  /// drops it.
  pub async fn keep_up(&self) {
    loop {
      if let Err(error) = self.renew().await {
        eprintln!("api: history: {error}");
      }
      sleep(BETWEEN_LOOKS).await;
    }
  }

  /// Changes over to the newest index in one step. After an error the one
  /// before stays.
  pub async fn renew(&self) -> Result<()> {
    let folder = self.folder.clone();
    let known = self.index.borrow().clone();
    let newer = spawn_blocking(move || newer(&folder, known.as_deref())).await??;
    if let Some(index) = newer {
      let (first, last) = (index.first_ledger(), index.last_ledger());
      self.index.send_replace(Some(Arc::new(index)));
      eprintln!("api: history is open from ledger {first} to {last}");
    }
    Ok(())
  }

  /// All of an answer has to come from the same one.
  pub fn index(&self) -> std::result::Result<Arc<Index>, Unanswered> {
    self.index.borrow().clone().ok_or(Unanswered::NotOpen)
  }

  /// Reads in a thread of its own. It keeps its place until it is done, also
  /// when nobody waits for the answer any more.
  pub async fn read<T: Send + 'static>(
    &self,
    index: &Arc<Index>,
    work: impl FnOnce(&Index) -> Result<T> + Send + 'static,
  ) -> std::result::Result<T, Unanswered> {
    let place = Arc::clone(&self.readers).acquire_owned();
    let Ok(Ok(place)) = timeout(PATIENCE, place).await else {
      return Err(Unanswered::Busy);
    };
    let index = Arc::clone(index);
    let task = spawn_blocking(move || {
      let _place = place;
      work(&index)
    });
    Ok(task.await.map_err(Error::from)??)
  }
}

// None when the known one is the newest
fn newer(folder: &Path, known: Option<&Index>) -> Result<Option<Index>> {
  let manifest = Manifest::existing(folder)?;
  if known.is_some_and(|known| *known.manifest() == manifest) {
    return Ok(None);
  }
  Index::open_as(manifest, folder, known).map(Some)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::blocks::Part;
  use crate::history::file::tests::Folder;
  use crate::history::groups::merge_all;
  use crate::history::index::{CallSearch, Subject};
  use crate::history::ledger::LedgerFacts;
  use crate::history::model::{self, LifeKind};
  use crate::history::rows::Position;
  use crate::history::sample::{addresses, ledgers, parts, reopened, some_ledgers, store};
  use proptest::prelude::*;
  use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
  use tokio::runtime::Runtime;
  use tokio::task::yield_now;
  use tokio::time::advance;

  // what a page of a list says, and where the next one starts
  type Page = (Vec<String>, Option<Position>);
  type List = Box<dyn Fn(&Index, Position, usize) -> Page>;

  fn page<T: std::fmt::Debug>(items: &[T], position: fn(&T) -> Position, more: bool) -> Page {
    let last = items.last().filter(|_| more).map(position);
    (items.iter().map(|item| format!("{item:?}")).collect(), last)
  }

  // everything that pages lead through
  fn lists() -> Vec<List> {
    let mut lists: Vec<List> = Vec::new();
    for address in addresses() {
      lists.push(Box::new(move |index, before, limit| {
        let rows = index.page(&Subject::Account(address), before, limit);
        let rows = rows.unwrap();
        page(&rows, |row| row.position, rows.len() == limit)
      }));
    }
    for number in 0..10 {
      let contract = [number; 32];
      for what in [None, Some(LifeKind::Extended)] {
        lists.push(Box::new(move |index, before, limit| {
          let subject = model::Subject::Contract(contract);
          let lives = index.lives().page(&subject, what, before, limit);
          let lives = lives.unwrap();
          page(&lives.lives, |lives| lives.position, lives.has_more)
        }));
      }
      lists.push(Box::new(move |index, before, limit| {
        let search = CallSearch {
          contract,
          function: None,
          first_ledger: 0,
          before,
        };
        let end = std::time::Instant::now() + Duration::from_secs(600);
        let found = index.calls(&search, limit, end).unwrap();
        page(
          &found.calls,
          |call| call.position,
          found.calls.len() == limit,
        )
      }));
    }
    lists
  }

  struct Walk {
    list: List,
    whole: Vec<String>,
    found: Vec<String>,
    before: Option<Position>,
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]
    #[test]
    fn a_walk_gives_everything_once_while_the_index_grows(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 4..9),
      at_first in 1usize..4,
      merges in prop::collection::vec(any::<bool>(), 10),
      transactions_per_group in 1u64..1000,
      limit in 1usize..12,
    ) {
      let runtime = Runtime::new().unwrap();
      let parts = parts(&ledgers, &cuts);
      let (first, later) = parts.split_at(at_first.min(parts.len()));
      let folder = Folder::create();
      store(folder.path(), first, false);
      let current = Current::new(folder.path().to_owned());
      runtime.block_on(current.renew()).unwrap();
      let index = current.index().unwrap();
      let walk = |list: List| Walk {
        whole: list(&index, Position::END, usize::MAX).0,
        list,
        found: Vec::new(),
        before: Some(Position::END),
      };
      let mut walks: Vec<Walk> = lists().into_iter().map(walk).collect();
      drop(index);

      let mut steps = later.iter().zip(merges);
      while walks.iter().any(|walk| walk.before.is_some()) {
        let index = current.index().unwrap();
        for walk in &mut walks {
          if let Some(before) = walk.before {
            let (items, next) = (walk.list)(&index, before, limit);
            prop_assert!(next.is_none_or(|next| next < before));
            walk.found.extend(items);
            walk.before = next;
          }
        }
        if let Some((part, merge)) = steps.next() {
          store(folder.path(), &[part], false);
          if merge {
            merge_all(reopened(folder.path()), transactions_per_group).unwrap();
          }
          runtime.block_on(current.renew()).unwrap();
          let last = part[part.len() - 1].sequence;
          prop_assert_eq!(current.index().unwrap().last_ledger(), last);
        }
      }
      for walk in walks {
        prop_assert_eq!(walk.found, walk.whole);
      }
    }
  }

  #[tokio::test]
  async fn an_index_that_cannot_be_opened_leaves_the_one_before() {
    let ledgers = some_ledgers();
    let (old, new) = ledgers.split_at(ledgers.len() / 2);
    let folder = Folder::create();
    let current = Current::new(folder.path().to_owned());
    assert!(current.renew().await.is_err());
    assert!(matches!(current.index(), Err(Unanswered::NotOpen)));

    store(folder.path(), &[old], false);
    current.renew().await.unwrap();
    let before = current.index().unwrap();
    current.renew().await.unwrap();
    assert!(Arc::ptr_eq(&current.index().unwrap(), &before));

    store(folder.path(), &[new], false);
    let whole = folder.files();
    let first = new[0].sequence.to_string();
    let is_read = |name: &&PathBuf| {
      let is_new = name.to_string_lossy().contains(&first);
      let is_manifest = name.extension().is_some_and(|end| end == "json");
      (is_new || is_manifest) && !name.ends_with("days") // no answer needs the sums
    };
    let damaged: Vec<_> = whole.keys().filter(is_read).collect();
    assert_eq!(damaged.len(), 9, "{damaged:?}");
    for name in damaged {
      std::fs::write(folder.path().join(name), b"{").unwrap();
      assert!(current.renew().await.is_err(), "{name:?}");
      assert!(Arc::ptr_eq(&current.index().unwrap(), &before));
      folder.write(&whole);
    }
    current.renew().await.unwrap();
    let last = new[new.len() - 1].sequence;
    assert_eq!(current.index().unwrap().last_ledger(), last);
  }

  // twice all of it would be too much memory for a moment
  #[tokio::test]
  async fn a_newer_index_opens_only_what_is_new() {
    let ledgers = some_ledgers();
    let (old, new) = ledgers.split_at(ledgers.len() / 2);
    let folder = Folder::create();
    store(folder.path(), &[old], false);
    let current = Current::new(folder.path().to_owned());
    current.renew().await.unwrap();
    let known = current.index().unwrap().manifest().segments[0].folder(folder.path());
    for part in Part::ALL.into_iter().filter(|part| *part != Part::Lives) {
      std::fs::remove_file(known.join(part.name())).unwrap();
    }
    store(folder.path(), &[new], false);
    assert!(Index::open(folder.path()).is_err());
    current.renew().await.unwrap();
    let index = current.index().unwrap();
    for ledger in [&old[old.len() - 1], &new[0]] {
      let hash = ledger.transactions[0].hash;
      assert_eq!(index.ledgers(&hash).unwrap(), [ledger.sequence]);
    }
  }

  #[tokio::test(start_paused = true)]
  async fn a_minute_later_it_looks_again() {
    let ledgers = some_ledgers();
    let (old, new) = ledgers.split_at(ledgers.len() / 2);
    let folder = Folder::create();
    let current = Current::new(folder.path().to_owned());
    let end = |ledgers: &[_]| ledgers.last().map(|ledger: &LedgerFacts| ledger.sequence);
    let last_ledger = || current.index().ok().map(|index| index.last_ledger());
    let a_minute = Duration::from_secs(60);
    let look = async {
      sleep(a_minute / 2).await;
      assert_eq!(last_ledger(), None);
      store(folder.path(), &[old], false);
      sleep(a_minute).await;
      assert_eq!(last_ledger(), end(old));
      store(folder.path(), &[new], false);
      sleep(a_minute).await;
      assert_eq!(last_ledger(), end(new));
    };
    tokio::select! {
      () = current.keep_up() => panic!("it ended"),
      () = look => {}
    }
  }

  async fn opened() -> (Folder, Arc<Current>, Arc<Index>) {
    let folder = Folder::create();
    store(folder.path(), &[&some_ledgers()], false);
    let current = Current::new(folder.path().to_owned());
    current.renew().await.unwrap();
    let index = current.index().unwrap();
    (folder, Arc::new(current), index)
  }

  #[tokio::test]
  async fn four_read_at_once_and_the_others_wait() {
    let (_folder, current, index) = opened().await;
    let open = Arc::new(AtomicUsize::new(0));
    let reads = (0..24).map(|number| {
      let open = Arc::clone(&open);
      current.read(&index, move |_| {
        let now = open.fetch_add(1, Ordering::SeqCst) + 1;
        std::thread::sleep(Duration::from_millis(5));
        open.fetch_sub(1, Ordering::SeqCst);
        Ok((number, now))
      })
    });
    let answers = futures_util::future::join_all(reads).await;
    let answers: Vec<_> = answers
      .into_iter()
      .map(std::result::Result::unwrap)
      .collect();
    assert_eq!(answers.iter().map(|(_, now)| *now).max(), Some(4));
    assert!(answers.iter().map(|(number, _)| *number).eq(0..24));
  }

  #[tokio::test(start_paused = true)]
  async fn whoever_waits_for_five_seconds_is_sent_away() {
    let (_folder, current, index) = opened().await;
    let done = Arc::new(AtomicBool::new(false));
    let slow = || {
      let (current, index) = (Arc::clone(&current), Arc::clone(&index));
      let done = Arc::clone(&done);
      tokio::spawn(async move {
        let wait = move |_: &Index| {
          while !done.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(1));
          }
          Ok(())
        };
        current.read(&index, wait).await
      })
    };
    let slow: Vec<_> = (0..READERS).map(|_| slow()).collect();
    while current.readers.available_permits() > 0 {
      yield_now().await;
    }
    let ask = || {
      let (current, index) = (Arc::clone(&current), Arc::clone(&index));
      tokio::spawn(async move { current.read(&index, |index| Ok(index.last_ledger())).await })
    };
    // nobody waits for the first one any more at the second try, but it reads on
    for _ in 0..2 {
      let waits = ask();
      yield_now().await;
      advance(Duration::from_millis(4_990)).await;
      assert!(!waits.is_finished());
      advance(Duration::from_millis(20)).await;
      assert!(matches!(waits.await.unwrap(), Err(Unanswered::Busy)));
      slow[0].abort();
    }

    done.store(true, Ordering::SeqCst);
    for slow in slow.into_iter().skip(1) {
      slow.await.unwrap().unwrap();
    }
    assert_eq!(ask().await.unwrap().unwrap(), index.last_ledger());
  }

  #[tokio::test]
  async fn an_error_or_a_panic_is_only_the_answer_of_one_question() {
    let (_folder, current, index) = opened().await;
    for _ in 0..READERS + 1 {
      let wrong = current.read(&index, |_| Err::<(), _>(Error::Unexpected("no".to_owned())));
      assert!(matches!(wrong.await, Err(Unanswered::Failed(_))));
      let panics = current.read(&index, |_| -> Result<()> { panic!("in a test") });
      assert!(matches!(panics.await, Err(Unanswered::Failed(_))));
    }
    let last = current.read(&index, |index| Ok(index.last_ledger()));
    assert_eq!(last.await.unwrap(), index.last_ledger());
  }
}
