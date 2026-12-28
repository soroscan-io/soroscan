use std::time::Instant;

use futures_util::StreamExt;
use tokio::task::spawn_blocking;

use crate::error::{Error, Result, ledger_error};
use crate::history::chain::{Chain, Link};
use crate::history::chunk::Chunk;
use crate::history::manifest::{Manifest, Segment};
use crate::history::reader::Reader;
use crate::history::room::Room;
use crate::history::store::Store;

pub const LEDGERS_PER_CHUNK: u32 = 64_000;

/// Ledgers in a row that make one segment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
  pub first: u32,
  pub last: u32,
}

impl Span {
  /// A chunk is one folder of the archive. The first one starts with ledger
  /// 2, because the archive does. None for a chunk beyond all ledgers.
  pub fn of_chunk(chunk: u32, ledgers_per_chunk: u32) -> Option<Self> {
    let first = chunk.checked_mul(ledgers_per_chunk)?;
    let next = first.checked_add(ledgers_per_chunk)?;
    Some(Self {
      first: first.max(2),
      last: next.checked_sub(1)?,
    })
  }

  fn meets(&self, other: &Self) -> bool {
    self.first <= other.last && self.last >= other.first
  }

  fn holds(&self, other: &Self) -> bool {
    self.first <= other.first && self.last >= other.last
  }
}

/// Builds an index from ledgers, segment by segment.
pub struct Builder {
  pub reader: Reader,
  pub store: Store,
}

impl Builder {
  pub fn open(reader: Reader, room: Room, separate: bool) -> Result<Self> {
    let store = Store::open(room, separate)?;
    Ok(Self { reader, store })
  }

  /// Builds the segments that are not there yet. While one is written, the
  /// ledgers of the next one are read.
  pub async fn build(self, spans: &[Span]) -> Result<Store> {
    let Self { reader, store } = self;
    let separate = store.manifest().separate;
    let room = store.room().clone();
    let mut end = end_of(store.manifest())?;
    let spans = missing(store.manifest(), spans)?;
    let mut storing = spawn_blocking(|| Ok(store));
    for span in spans {
      let started = Instant::now();
      if separate {
        end = before(&reader, span).await?;
      }
      let collected = collect(&reader, &room, span, end).await;
      // waits for the segment before this one also when this one failed
      let store: Store = storing.await??;
      let (chunk, segment) = collected?;
      end = segment.end()?;
      let elapsed = started.elapsed();
      eprintln!(
        "history: {}-{} read in {elapsed:.0?}",
        span.first, span.last
      );
      storing = spawn_blocking(move || store.add(chunk, segment));
    }
    storing.await?
  }
}

/// The ledger after which the index goes on.
pub fn end_of(manifest: &Manifest) -> Result<Link> {
  let last = manifest.segments.last();
  last.map_or(Ok(Link::GENESIS), Segment::end)
}

// the spans that are neither built nor named twice
fn missing(manifest: &Manifest, spans: &[Span]) -> Result<Vec<Span>> {
  let built = manifest.segments.iter().map(|segment| Span {
    first: segment.first_ledger,
    last: segment.last_ledger,
  });
  let mut covered: Vec<Span> = built.collect();
  let mut missing = Vec::new();
  for span in spans {
    match covered.iter().find(|known| known.meets(span)) {
      None => {
        covered.push(*span);
        missing.push(*span);
      }
      // a chunk can have become a part of a larger segment
      Some(known) if known.holds(span) => {
        eprintln!("history: {}-{} is built already", span.first, span.last);
      }
      Some(_) => {
        let reason = format!("{}-{} is built only in part", span.first, span.last);
        return Err(Error::Usage(reason));
      }
    }
  }
  Ok(missing)
}

// the end of the ledger before a span that follows nothing that was built
async fn before(reader: &Reader, span: Span) -> Result<Link> {
  if span.first == 2 {
    return Ok(Link::GENESIS);
  }
  let ledger = reader.ledger(span.first.saturating_sub(1)).await?;
  Ok((&ledger).into())
}

async fn collect(
  reader: &Reader,
  room: &Room,
  span: Span,
  before: Link,
) -> Result<(Chunk, Segment)> {
  if before.sequence.checked_add(1) != Some(span.first) {
    let reason = format!(
      "{} does not follow {}, where the index ends; out of order works only with --separate",
      span.first, before.sequence
    );
    return Err(Error::Usage(reason));
  }
  // the store looks as well, but only after minutes of reading
  room.check()?;
  let mut chain = Chain::after(before);
  let mut chunk = Chunk::new(span.first);
  let mut first = None;
  let mut ledgers = std::pin::pin!(reader.ledgers(span.first..=span.last));
  while let Some(ledger) = ledgers.next().await {
    let ledger = ledger?;
    chain.extend(&ledger)?;
    chunk.add(&ledger)?;
    ledger.log_differences();
    first = first.or(chain.last);
  }
  let last = chain.last.filter(|last| last.sequence == span.last);
  let (Some(first), Some(last)) = (first, last) else {
    return Err(ledger_error(span.last, "was not reached"));
  };
  Ok((chunk, Segment::new(first, last)))
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
pub mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::reader::Lake;
  use crate::history::sample::reopened;
  use crate::lake::object_key;
  use std::path::{Path, PathBuf};

  const SPANS: [Span; 3] = [
    Span { first: 2, last: 5 },
    Span { first: 6, last: 9 },
    Span {
      first: 10,
      last: 13,
    },
  ];

  pub fn object(lake: &Path, sequence: u32) -> PathBuf {
    lake.join(object_key(sequence))
  }

  /// The first ledgers of the network, in a folder that a test can damage.
  pub fn lake() -> Folder {
    let lake = Folder::create();
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    std::fs::create_dir(object(lake.path(), 2).parent().unwrap()).unwrap();
    for sequence in 2..=13 {
      let copied = std::fs::copy(object(&fixtures, sequence), object(lake.path(), sequence));
      copied.unwrap();
    }
    lake
  }

  pub fn reader(lake: &Folder) -> Reader {
    Reader {
      lake: Lake::Folder(lake.path().to_owned()),
      requests: 4,
      threads: 2,
    }
  }

  pub async fn build(lake: &Folder, index: &Folder, spans: &[Span], separate: bool) -> Result<()> {
    build_keeping(None, lake, index, spans, separate).await
  }

  async fn build_keeping(
    keep_free: Option<u32>,
    lake: &Folder,
    index: &Folder,
    spans: &[Span],
    separate: bool,
  ) -> Result<()> {
    let room = Room {
      folder: index.path().to_owned(),
      keep_free,
    };
    let builder = Builder::open(reader(lake), room, separate)?;
    builder.build(spans).await.map(drop)
  }

  pub fn segments(index: &Folder) -> Vec<(u32, u32)> {
    let manifest = Manifest::load(index.path()).unwrap();
    let segments = manifest.map_or(Vec::new(), |manifest| manifest.segments);
    let ends = |segment: &Segment| (segment.first_ledger, segment.last_ledger);
    segments.iter().map(ends).collect()
  }

  #[tokio::test]
  async fn a_damaged_ledger_stops_the_build_and_the_rest_can_follow_later() {
    let whole = Folder::create();
    build(&lake(), &whole, &SPANS, false).await.unwrap();
    assert_eq!(segments(&whole), [(2, 5), (6, 9), (10, 13)]);

    let changed = |path: &Path| {
      let mut bytes = std::fs::read(path).unwrap();
      bytes[100] ^= 1;
      std::fs::write(path, bytes).unwrap();
    };
    let missing = |path: &Path| std::fs::remove_file(path).unwrap();
    let cut = |path: &Path| {
      let bytes = std::fs::read(path).unwrap();
      std::fs::write(path, &bytes[..bytes.len() - 1]).unwrap();
    };
    let swapped = |path: &Path| {
      let next = object(path.parent().unwrap().parent().unwrap(), 8);
      let bytes = std::fs::read(path).unwrap();
      std::fs::copy(&next, path).unwrap();
      std::fs::write(&next, bytes).unwrap();
    };
    let damages: [&dyn Fn(&Path); 4] = [&changed, &missing, &cut, &swapped];
    for damage in damages {
      let index = Folder::create();
      let damaged = lake();
      damage(&object(damaged.path(), 7));
      assert!(build(&damaged, &index, &SPANS, false).await.is_err());
      assert_eq!(segments(&index), [(2, 5)]);
      build(&lake(), &index, &SPANS, false).await.unwrap();
      assert_eq!(index.files(), whole.files());
    }
  }

  #[tokio::test]
  async fn a_disk_without_room_stops_the_build_and_it_can_go_on_later() {
    let lake = lake();
    let whole = Folder::create();
    build(&lake, &whole, &SPANS, false).await.unwrap();
    let no_ledgers = Folder::create();
    for built in 0..SPANS.len() {
      let index = Folder::create();
      build(&lake, &index, &SPANS[..built], false).await.unwrap();
      // it stops before it could miss a ledger
      let stopped = build_keeping(Some(u32::MAX), &no_ledgers, &index, &SPANS, false).await;
      assert!(matches!(stopped, Err(Error::NoRoom { .. })));
      assert_eq!(segments(&index).len(), built);
      build(&lake, &index, &SPANS, false).await.unwrap();
      assert_eq!(index.files(), whole.files());
    }
    for easy in [0, 1] {
      let index = Folder::create();
      let built = build_keeping(Some(easy), &lake, &index, &SPANS, false).await;
      built.unwrap();
      assert_eq!(index.files(), whole.files());
    }
  }

  #[tokio::test]
  async fn only_separate_segments_can_leave_a_gap() {
    let lake = lake();
    let index = Folder::create();
    let [_, second, third] = SPANS;
    assert!(build(&lake, &index, &[second], false).await.is_err());
    assert_eq!(segments(&index), []);

    let index = Folder::create();
    build(&lake, &index, &[third], true).await.unwrap();
    build(&lake, &index, &SPANS, true).await.unwrap();
    assert_eq!(segments(&index), [(2, 5), (6, 9), (10, 13)]);
    let overlapping = Span { first: 5, last: 6 };
    assert!(build(&lake, &index, &[overlapping], true).await.is_err());
    assert!(build(&lake, &index, &[], false).await.is_err());
  }

  #[tokio::test]
  async fn a_chunk_inside_a_larger_segment_is_built() {
    let lake = lake();
    let [first, second, third] = SPANS;
    let whole = Folder::create();
    build(&lake, &whole, &SPANS, false).await.unwrap();
    reopened(whole.path()).merge(0..2).unwrap();

    let index = Folder::create();
    build(&lake, &index, &[first, second], false).await.unwrap();
    reopened(index.path()).merge(0..2).unwrap();
    assert_eq!(segments(&index), [(2, 9)]);
    build(&lake, &index, &[second, first], false).await.unwrap();
    assert_eq!(segments(&index), [(2, 9)]);
    build(&lake, &index, &SPANS, false).await.unwrap();
    assert_eq!(segments(&index), [(2, 9), (third.first, third.last)]);
    assert!(index.files() == whole.files());

    for (first, last) in [(9, 10), (2, 10), (2, 13)] {
      let part = build(&lake, &index, &[Span { first, last }], false).await;
      let error = part.unwrap_err().to_string();
      assert!(error.contains("only in part"), "{error}");
    }
  }
}
