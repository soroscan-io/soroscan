use tokio::sync::oneshot;

use crate::error::{Error, Result, ledger_error};
use crate::history::build::{Builder, Span, end_of};
use crate::history::groups::merge_all;
use crate::history::reader::Reader;
use crate::history::room::Room;
use crate::history::store::Store;

/// Keeps a finished index current: builds every chunk that the archive holds
/// as a whole by now, then merges every group of segments that is full.
pub async fn follow(
  reader: Reader,
  room: Room,
  ledgers_per_chunk: u32,
  transactions_per_group: u64,
) -> Result<()> {
  let store = Store::open_shared(room)?;
  let end = end_of(store.manifest())?.sequence;
  let spans = complete_chunks(&reader, end, ledgers_per_chunk).await?;
  if spans.is_empty() {
    eprintln!("history: no new chunk is complete, the index ends with ledger {end}");
  }
  let store = Builder { reader, store }.build(&spans).await?;
  merge_apart(store, transactions_per_group).await
}

/// Merges in a thread that nobody waits for when the program has to stop. A
/// merge takes many minutes, and it may end at any moment.
pub async fn merge_apart(store: Store, transactions_per_group: u64) -> Result<()> {
  let (sender, receiver) = oneshot::channel();
  std::thread::spawn(move || sender.send(merge_all(store, transactions_per_group).map(drop)));
  let nothing = |_| Error::Unexpected("the merge ended without an answer".to_owned());
  receiver.await.map_err(nothing)?
}

// Every step asks for a later chunk, and the archive ends somewhere.
async fn complete_chunks(reader: &Reader, end: u32, ledgers_per_chunk: u32) -> Result<Vec<Span>> {
  let mut spans = Vec::new();
  let mut next = end.saturating_add(1);
  loop {
    let chunk = next.checked_div(ledgers_per_chunk);
    let span = chunk.and_then(|chunk| Span::of_chunk(chunk, ledgers_per_chunk));
    let span = span.filter(|span| span.first == next);
    let span = span.ok_or_else(|| ledger_error(next, "is not the first one of a chunk"))?;
    if !is_complete(reader, span, ledgers_per_chunk).await? {
      return Ok(spans);
    }
    spans.push(span);
    next = span.last.saturating_add(1);
  }
}

// The archive gets its ledgers in order, so with the last one of a chunk it
// has them all. When it goes on without that one, it has a hole.
async fn is_complete(reader: &Reader, span: Span, ledgers_per_chunk: u32) -> Result<bool> {
  if has(reader, span.last).await? {
    return Ok(true);
  }
  for further in [1, ledgers_per_chunk] {
    let goes_on = has(reader, span.last.saturating_add(further)).await?;
    // it can have come in the meantime
    if goes_on && !has(reader, span.last).await? {
      return Err(ledger_error(
        span.last,
        "is missing in the archive, but later ones are there",
      ));
    }
  }
  Ok(false)
}

async fn has(reader: &Reader, sequence: u32) -> Result<bool> {
  match reader.ledger(sequence).await {
    Ok(_) => Ok(true),
    Err(Error::NotAvailable(_)) => Ok(false),
    Err(error) => Err(error),
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::build::tests::{build, lake, object, reader, segments};
  use crate::history::file::tests::Folder;
  use crate::history::sample::reopened;
  use std::time::Duration;
  use tokio::runtime::Builder as RuntimeBuilder;

  const LEDGERS_PER_CHUNK: u32 = 3;
  // the archive ends with ledger 13, within the fifth chunk
  const CHUNKS: [Span; 4] = [
    Span { first: 2, last: 2 },
    Span { first: 3, last: 5 },
    Span { first: 6, last: 8 },
    Span { first: 9, last: 11 },
  ];
  const ENDS: [(u32, u32); 4] = [(2, 2), (3, 5), (6, 8), (9, 11)];

  async fn run(lake: &Folder, index: &Folder, transactions_per_group: u64) -> Result<()> {
    let room = Room {
      folder: index.path().to_owned(),
      keep_free: None,
    };
    follow(
      reader(lake),
      room,
      LEDGERS_PER_CHUNK,
      transactions_per_group,
    )
    .await
  }

  // an index that holds the first of the chunks
  async fn started(lake: &Folder) -> Folder {
    let index = Folder::create();
    build(lake, &index, &CHUNKS[..1], false).await.unwrap();
    index
  }

  fn without(sequences: impl IntoIterator<Item = u32>) -> Folder {
    let lake = lake();
    for sequence in sequences {
      std::fs::remove_file(object(lake.path(), sequence)).unwrap();
    }
    lake
  }

  #[tokio::test]
  async fn every_complete_chunk_is_built_and_every_full_group_merged() {
    let lake = lake();
    let whole = Folder::create();
    build(&lake, &whole, &CHUNKS, false).await.unwrap();
    let index = started(&lake).await;
    run(&lake, &index, u64::MAX).await.unwrap();
    assert_eq!(segments(&index), ENDS);
    assert!(index.files() == whole.files());

    // ledger 3 has the only transaction
    reopened(whole.path()).merge(0..2).unwrap();
    let again = started(&lake).await;
    for index in [&index, &again, &again] {
      run(&lake, index, 1).await.unwrap();
      assert_eq!(segments(index), [(2, 5), (6, 8), (9, 11)]);
      assert!(index.files() == whole.files());
    }
  }

  #[test]
  fn one_thread_that_may_block_is_enough() {
    let mut builder = RuntimeBuilder::new_multi_thread();
    let runtime = builder.enable_all().max_blocking_threads(1).build();
    let runtime = runtime.unwrap();
    let work = async {
      let lake = lake();
      let index = started(&lake).await;
      run(&lake, &index, 1).await
    };
    let limit = Duration::from_secs(20);
    let ended = runtime.block_on(async { tokio::time::timeout(limit, work).await });
    // a thread that waits for itself would hold up the end of the runtime too
    runtime.shutdown_background();
    assert!(matches!(ended, Ok(Ok(()))), "{ended:?}");
  }

  #[tokio::test]
  async fn a_hole_or_a_wrong_ledger_is_an_error() {
    let wrong = |sequence| {
      let lake = lake();
      let [this, next] = [sequence, sequence + 1].map(|sequence| object(lake.path(), sequence));
      std::fs::copy(next, this).unwrap();
      lake
    };
    for (damaged, built) in [
      (without([4]), 1),
      (without([5]), 1),
      (without([5, 6]), 1),
      (without([5, 6, 7]), 1),
      (without([11]), 1),
      (without([7]), 2),
      (wrong(4), 1),
      (wrong(5), 1),
      (wrong(7), 2),
    ] {
      let index = started(&lake()).await;
      assert!(run(&damaged, &index, u64::MAX).await.is_err());
      assert_eq!(segments(&index), ENDS[..built]);
      run(&lake(), &index, u64::MAX).await.unwrap();
      assert_eq!(segments(&index), ENDS);
    }
  }

  #[tokio::test]
  async fn an_archive_that_ends_within_a_chunk_is_a_normal_end() {
    for (end, built) in [(2, 1), (4, 1), (5, 2), (6, 2), (8, 3), (11, 4)] {
      let lake = without(end + 1..=13);
      let index = started(&lake).await;
      run(&lake, &index, u64::MAX).await.unwrap();
      assert_eq!(segments(&index), ENDS[..built]);
    }
  }

  #[tokio::test]
  async fn it_goes_on_only_where_a_chunk_begins() {
    let lake = lake();
    let index = Folder::create();
    assert!(run(&lake, &index, u64::MAX).await.is_err());
    assert!(index.files().is_empty());
    let part = Span { first: 2, last: 3 };
    build(&lake, &index, &[part], false).await.unwrap();
    let error = run(&lake, &index, u64::MAX).await.unwrap_err().to_string();
    assert!(error.contains("first one of a chunk"), "{error}");
  }
}
