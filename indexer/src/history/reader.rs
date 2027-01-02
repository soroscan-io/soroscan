use std::mem::ManuallyDrop;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use futures_util::stream::{self, Stream, StreamExt};
use stellar_xdr::LedgerCloseMeta;
use tokio::runtime::{Builder, Runtime};
use tokio::sync::Semaphore;

use crate::error::{Error, Result, ledger_error};
use crate::history::file::at;
use crate::history::ledger::LedgerFacts;
use crate::lake::{STACK_BYTES, decode, object_key};
use crate::remote::Archive;

const FIRST_PAUSE: Duration = Duration::from_secs(1);
const LONGEST_PAUSE: Duration = Duration::from_secs(60);
// with the pauses above this gives up after about an hour
const ATTEMPTS: u32 = 64;
// so many downloads per request may wait for a slower one before them
const WAITING: usize = 8;

const SINGLE_THREADS: usize = 2;

/// Where ledgers come from: the public archive, or a folder with its layout.
#[derive(Clone)]
pub enum Lake {
  Archive(Archive),
  Folder(PathBuf),
}

impl Lake {
  async fn object(&self, sequence: u32) -> Result<Vec<u8>> {
    match self {
      Self::Archive(archive) => archive.download(sequence).await,
      Self::Folder(folder) => read_object(folder.join(object_key(sequence)), sequence).await,
    }
  }

  /// The ledgers from `first` to `last`. A folder may hold only some of them.
  pub fn sequences(&self, first: u32, last: u32) -> Result<Vec<u32>> {
    let Self::Folder(folder) = self else {
      return Ok((first..=last).collect());
    };
    let mut sequences = Vec::new();
    for partition in entries(folder)? {
      if partition.is_dir() {
        sequences.extend(
          entries(&partition)?
            .iter()
            .filter_map(|path| sequence_of(path)),
        );
      }
    }
    sequences.retain(|sequence| (first..=last).contains(sequence));
    sequences.sort_unstable();
    Ok(sequences)
  }
}

fn entries(folder: &Path) -> Result<Vec<PathBuf>> {
  std::fs::read_dir(folder)
    .and_then(|entries| entries.map(|entry| Ok(entry?.path())).collect())
    .map_err(at(folder))
}

fn sequence_of(path: &Path) -> Option<u32> {
  let name = path.file_name()?.to_str()?.strip_suffix(".xdr.zst")?;
  name.split_once("--")?.1.parse().ok()
}

async fn read_object(path: PathBuf, sequence: u32) -> Result<Vec<u8>> {
  tokio::task::spawn_blocking(move || match std::fs::read(&path) {
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
      Err(Error::NotAvailable(sequence))
    }
    outcome => outcome.map_err(at(&path)),
  })
  .await?
}

/// Reads single ledgers in threads of its own. A thread keeps the memory of the
/// largest ledger it had, so this is no work for all threads of a program.
pub struct SingleLedgers {
  lake: Lake,
  // to drop it would wait for its threads, which async code must not do
  threads: ManuallyDrop<Runtime>,
}

impl SingleLedgers {
  pub fn new(lake: Lake) -> Result<Self> {
    let threads = Builder::new_current_thread()
      .max_blocking_threads(SINGLE_THREADS)
      .thread_stack_size(STACK_BYTES)
      .build();
    let threads = threads.map_err(|error| Error::Usage(format!("start threads: {error}")))?;
    Ok(Self {
      lake,
      threads: ManuallyDrop::new(threads),
    })
  }

  /// Does not try again when it fails.
  pub async fn read(&self, sequence: u32) -> Result<LedgerFacts> {
    let read = move |meta: &LedgerCloseMeta| LedgerFacts::read(sequence, meta);
    self.with(sequence, read).await
  }

  /// What `read` finds in a ledger that nobody has checked yet.
  pub async fn with<T: Send + 'static>(
    &self,
    sequence: u32,
    read: impl FnOnce(&LedgerCloseMeta) -> Result<T> + Send + 'static,
  ) -> Result<T> {
    let compressed = self.lake.object(sequence).await?;
    let read = move || read(&decode(sequence, &compressed)?);
    self.threads.spawn_blocking(read).await?
  }
}

/// Reads ledgers with many requests at once and gives them out in order.
#[derive(Clone)]
pub struct Reader {
  pub lake: Lake,
  pub requests: usize,
  pub threads: usize,
}

impl Reader {
  pub async fn ledger(&self, sequence: u32) -> Result<LedgerFacts> {
    let mut ledgers = std::pin::pin!(self.ledgers(std::iter::once(sequence)));
    let ledger = ledgers.next().await;
    ledger.unwrap_or(Err(Error::NotAvailable(sequence)))
  }

  /// Every ledger passed the checks against its own header. That it follows
  /// the one before it is for the caller to check, who knows both.
  pub fn ledgers(
    &self,
    sequences: impl Iterator<Item = u32> + Send,
  ) -> impl Stream<Item = Result<LedgerFacts>> {
    self.each(sequences, LedgerFacts::read)
  }

  /// What `take` finds in each of these ledgers, in their order.
  pub fn each<T: Send + 'static>(
    &self,
    sequences: impl Iterator<Item = u32> + Send,
    take: fn(u32, &LedgerCloseMeta) -> Result<T>,
  ) -> impl Stream<Item = Result<T>> {
    let lake = self.lake.clone();
    let requests = Arc::new(Semaphore::new(self.requests));
    let threads = Arc::new(Semaphore::new(self.threads));
    let downloads = stream::iter(sequences)
      .map(move |sequence| {
        // tasks of their own go on while the ledgers before them are worked on
        tokio::spawn(download(lake.clone(), sequence, requests.clone()))
      })
      .buffered(self.requests.saturating_mul(WAITING));
    downloads
      .map(move |object| tokio::spawn(read(object, threads.clone(), take)))
      .buffered(self.threads.saturating_mul(4))
      .map(|outcome| outcome?)
  }
}

type Object = (u32, Vec<u8>);

async fn read<T: Send + 'static>(
  object: std::result::Result<Result<Object>, tokio::task::JoinError>,
  threads: Arc<Semaphore>,
  take: fn(u32, &LedgerCloseMeta) -> Result<T>,
) -> Result<T> {
  let (sequence, compressed) = object??;
  let permit = threads.acquire_owned().await;
  tokio::task::spawn_blocking(move || {
    let found = take(sequence, &decode(sequence, &compressed)?);
    drop(permit);
    found
  })
  .await?
}

async fn download(lake: Lake, sequence: u32, requests: Arc<Semaphore>) -> Result<Object> {
  // kept while it pauses, so that an archive in trouble is not asked for more
  let _permit = requests.acquire_owned().await;
  let mut pause = FIRST_PAUSE;
  for _ in 1..ATTEMPTS {
    match lake.object(sequence).await {
      Err(error) if is_temporary(&error) => {
        eprintln!("history: {error}; ledger {sequence} again in {pause:?}");
        tokio::time::sleep(pause).await;
        pause = pause.saturating_mul(2).min(LONGEST_PAUSE);
      }
      outcome => return outcome.map(|object| (sequence, object)),
    }
  }
  lake
    .object(sequence)
    .await
    .map(|object| (sequence, object))
    .map_err(|error| ledger_error(sequence, format!("gave up: {error}")))
}

// a ledger that is missing, or a file that cannot be read, stays that way
fn is_temporary(error: &Error) -> bool {
  matches!(
    error,
    Error::Http(_) | Error::Refused { .. } | Error::Ledger { .. }
  )
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use axum::Router;
  use axum::extract::State;
  use axum::http::{StatusCode, Uri};
  use std::sync::Barrier;
  use std::sync::atomic::{AtomicUsize, Ordering};

  const REFUSED_ONCE: u32 = 5;

  #[derive(Default)]
  struct Requests {
    open: AtomicUsize,
    most_at_once: AtomicUsize,
    refused: AtomicUsize,
  }

  fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
  }

  fn fixture(uri: &Uri) -> PathBuf {
    fixtures().join(uri.path().trim_start_matches('/'))
  }

  // like the archive, but the first of a few ledgers takes the longest and
  // one ledger is refused at first
  async fn answer(
    State(requests): State<Arc<Requests>>,
    uri: Uri,
  ) -> std::result::Result<Vec<u8>, StatusCode> {
    let open = requests.open.fetch_add(1, Ordering::SeqCst) + 1;
    requests.most_at_once.fetch_max(open, Ordering::SeqCst);
    let path = fixture(&uri);
    let sequence = sequence_of(&path).unwrap();
    let wait = u64::from(4 - sequence % 4) * 15;
    tokio::time::sleep(Duration::from_millis(wait)).await;
    requests.open.fetch_sub(1, Ordering::SeqCst);
    if sequence == REFUSED_ONCE && requests.refused.fetch_add(1, Ordering::SeqCst) == 0 {
      return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    std::fs::read(path).map_err(|_| StatusCode::NOT_FOUND)
  }

  async fn answer_ledger_2_after_the_others(
    State(others): State<Arc<Semaphore>>,
    uri: Uri,
  ) -> Vec<u8> {
    let path = fixture(&uri);
    if sequence_of(&path) == Some(2) {
      others.acquire_many(11).await.unwrap().forget();
    }
    others.add_permits(1);
    std::fs::read(path).unwrap()
  }

  async fn reader(requests: Arc<Requests>) -> Reader {
    reader_of(Router::new().fallback(answer).with_state(requests)).await
  }

  async fn reader_of(routes: Router) -> Reader {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, routes).await });
    Reader {
      lake: Lake::Archive(Archive::new(&url).unwrap()),
      requests: 4,
      threads: 2,
    }
  }

  #[tokio::test]
  async fn ledgers_come_in_order_whatever_the_order_of_the_answers() {
    let requests = Arc::new(Requests::default());
    let reader = reader(requests.clone()).await;
    let ledgers = reader.ledgers(2..=13);
    let sequences = ledgers.map(|ledger| ledger.unwrap().sequence);
    let sequences: Vec<u32> = sequences.collect().await;
    assert_eq!(sequences, Vec::from_iter(2..=13));
    assert_eq!(requests.refused.load(Ordering::SeqCst), 2);
    assert_eq!(requests.most_at_once.load(Ordering::SeqCst), 4);
  }

  #[tokio::test]
  async fn a_slow_answer_does_not_hold_up_the_others() {
    let others = Arc::new(Semaphore::new(0));
    let routes = Router::new().fallback(answer_ledger_2_after_the_others);
    let reader = reader_of(routes.with_state(others)).await;
    let ledgers = reader.ledgers(2..=13).collect::<Vec<_>>();
    let ledgers = tokio::time::timeout(Duration::from_secs(20), ledgers).await;
    assert!(ledgers.unwrap().iter().all(Result::is_ok));
  }

  #[tokio::test]
  async fn a_ledger_that_is_not_there_is_an_error() {
    let reader = reader(Arc::default()).await;
    let missing = reader.ledger(14).await;
    assert!(matches!(missing, Err(Error::NotAvailable(14))));
  }

  #[tokio::test]
  async fn single_ledgers_are_read_in_two_threads_only() {
    let single = SingleLedgers::new(Lake::Folder(fixtures())).unwrap();
    let busy = Arc::new(Barrier::new(3));
    for _ in 0..2 {
      let busy = Arc::clone(&busy);
      single.threads.spawn_blocking(move || busy.wait());
    }
    let read = tokio::time::timeout(Duration::from_millis(200), single.read(12)).await;
    assert!(read.is_err());
    busy.wait();
    assert_eq!(single.read(12).await.unwrap().sequence, 12);
  }

  #[test]
  fn a_folder_tells_which_ledgers_it_has() {
    let lake = Lake::Folder(fixtures());
    assert_eq!(
      lake.sequences(12, 65_633_433).unwrap(),
      [
        12, 13, 9_993_097, 10_441_557, 53_761_201, 53_761_333, 58_762_775, 58_764_611, 63_493_989,
        65_633_432, 65_633_433
      ]
    );
  }
}
