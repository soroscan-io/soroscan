use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

use futures_util::StreamExt;

use crate::error::{Error, Result};
use crate::history::build::{Builder, LEDGERS_PER_CHUNK, Span};
use crate::history::calls;
use crate::history::chain::Chain;
use crate::history::dump::{Day, day_lines, day_name, day_of, transaction_line};
use crate::history::file::NewFile;
use crate::history::follow::{follow, merge_apart};
use crate::history::groups::TRANSACTIONS_PER_GROUP;
use crate::history::life_lines;
use crate::history::reader::{Lake, Reader};
use crate::history::room::Room;
use crate::history::sizes::sizes;
use crate::history::store::Store;
use crate::history::totals;
use crate::remote::{ARCHIVE_URL, Archive};

pub const USAGE: &str = "  indexer history build --dir DIR --chunks LIST [--requests N] [--threads N] [--keep-free GB] [--separate] [--lake FOLDER]
  indexer history merge --dir DIR [--keep-free GB]
  indexer history follow --dir DIR [--requests N] [--threads N] [--keep-free GB] [--lake FOLDER]
  indexer history dump --first N --last N [--lake FOLDER] [--out DIR] [--requests N] [--threads N]
  indexer history sizes --dir DIR
  indexer history calls --dir DIR --first N --last N [--kept]
  indexer history lives --dir DIR --first N --last N
  indexer history totals --dir DIR [--token T]...";

// options without a value
const SWITCHES: [&str; 2] = ["separate", "kept"];

const DEFAULT_REQUESTS: usize = 64;
const MAX_REQUESTS: usize = 256;

// one writes a segment, two look up the host of the archive
const THREADS_BESIDE_DECODING: usize = 3;

/// How many threads of the runtime the command behind these words may block.
/// Each one keeps memory of every ledger it decoded, and without a limit every
/// download at the start adds one. None can wait for another one: they read
/// files, look up a host, decode or write, and start nothing themselves.
pub fn blocking_threads(words: &[&str]) -> usize {
  let options = Options::read(words.get(1..).unwrap_or_default()).ok();
  let threads = options.and_then(|mut options| options.count("threads").ok()?);
  let threads = threads.unwrap_or_else(cores);
  threads.saturating_add(THREADS_BESIDE_DECODING)
}

fn cores() -> usize {
  std::thread::available_parallelism().map_or(1, usize::from)
}

/// Runs `indexer history`, with the words that follow it.
pub async fn run(words: &[&str]) -> Result<()> {
  match words {
    ["dump", options @ ..] => {
      let mut options = Options::read(options)?;
      let first = options.number("first")?;
      let last = options.number("last")?;
      let out = options.path("out").unwrap_or_else(|| PathBuf::from("."));
      let reader = reader(&mut options)?;
      options.finish()?;
      let (Some(first), Some(last)) = (first, last) else {
        return Err(Error::Usage("dump needs --first and --last".to_owned()));
      };
      dump(&reader, first, last, &out).await
    }
    ["build", options @ ..] => {
      let mut options = Options::read(options)?;
      let folder = options.path("dir");
      let chunks = options.text("chunks").map(chunks).transpose()?;
      let separate = options.switch("separate");
      let keep_free = options.number("keep-free")?;
      let reader = reader(&mut options)?;
      options.finish()?;
      let (Some(folder), Some(chunks)) = (folder, chunks) else {
        return Err(Error::Usage("build needs --dir and --chunks".to_owned()));
      };
      let room = Room { folder, keep_free };
      let builder = Builder::open(reader, room, separate)?;
      builder.build(&chunks).await.map(drop)
    }
    ["merge", options @ ..] => {
      let mut options = Options::read(options)?;
      let room = room(&mut options)?;
      options.finish()?;
      let store = Store::open_shared(room)?;
      merge_apart(store, TRANSACTIONS_PER_GROUP).await
    }
    ["follow", options @ ..] => {
      let mut options = Options::read(options)?;
      let room = room(&mut options)?;
      let reader = reader(&mut options)?;
      options.finish()?;
      follow(reader, room, LEDGERS_PER_CHUNK, TRANSACTIONS_PER_GROUP).await
    }
    ["sizes", options @ ..] => {
      let mut options = Options::read(options)?;
      let folder = options.path("dir");
      options.finish()?;
      let folder = folder.ok_or_else(|| Error::Usage("sizes needs --dir".to_owned()))?;
      print!("{}", sizes(&folder)?);
      Ok(())
    }
    ["calls", options @ ..] => {
      let mut options = Options::read(options)?;
      let folder = options.path("dir");
      let first = options.number("first")?;
      let last = options.number("last")?;
      let kept = options.switch("kept");
      options.finish()?;
      let (Some(folder), Some(first), Some(last)) = (folder, first, last) else {
        let reason = "calls needs --dir, --first and --last";
        return Err(Error::Usage(reason.to_owned()));
      };
      if kept {
        return calls::print_kept(&folder, first, last);
      }
      calls::print(&folder, first, last)
    }
    ["lives", options @ ..] => {
      let mut options = Options::read(options)?;
      let folder = options.path("dir");
      let first = options.number("first")?;
      let last = options.number("last")?;
      options.finish()?;
      let (Some(folder), Some(first), Some(last)) = (folder, first, last) else {
        let reason = "lives needs --dir, --first and --last";
        return Err(Error::Usage(reason.to_owned()));
      };
      life_lines::print(&folder, first, last)
    }
    ["totals", options @ ..] => {
      let mut options = Options::read(options)?;
      let folder = options.path("dir");
      let mut tokens = Vec::new();
      while let Some(token) = options.text("token") {
        tokens.push(token);
      }
      options.finish()?;
      let folder = folder.ok_or_else(|| Error::Usage("totals needs --dir".to_owned()))?;
      totals::print(&folder, &tokens)
    }
    _ => Err(Error::Usage(format!("usage:\n{USAGE}"))),
  }
}

// "0,5,10-12" names five chunks
fn chunks(list: &str) -> Result<Vec<Span>> {
  let wrong = || Error::Usage(format!("--chunks: {list} is no list like 0,5,10-12"));
  let mut spans = Vec::new();
  for part in list.split(',') {
    let (first, last) = part.split_once('-').unwrap_or((part, part));
    let first: u32 = first.parse().map_err(|_| wrong())?;
    let last: u32 = last.parse().map_err(|_| wrong())?;
    if first > last {
      return Err(wrong());
    }
    for chunk in first..=last {
      let span = Span::of_chunk(chunk, LEDGERS_PER_CHUNK);
      spans.push(span.ok_or_else(wrong)?);
    }
  }
  Ok(spans)
}

pub(crate) fn room(options: &mut Options<'_>) -> Result<Room> {
  let folder = options.path("dir");
  Ok(Room {
    folder: folder.ok_or_else(|| Error::Usage("--dir is missing".to_owned()))?,
    keep_free: options.number("keep-free")?,
  })
}

pub(crate) fn reader(options: &mut Options<'_>) -> Result<Reader> {
  let requests = options.count("requests")?.unwrap_or(DEFAULT_REQUESTS);
  if requests > MAX_REQUESTS {
    let reason = format!("--requests must be at most {MAX_REQUESTS}");
    return Err(Error::Usage(reason));
  }
  let lake = match options.path("lake") {
    Some(folder) => Lake::Folder(folder),
    None => Lake::Archive(Archive::new(ARCHIVE_URL)?),
  };
  Ok(Reader {
    lake,
    requests,
    threads: options.count("threads")?.unwrap_or_else(cores),
  })
}

async fn dump(reader: &Reader, first: u32, last: u32, out: &Path) -> Result<()> {
  let started = Instant::now();
  let sequences = reader.lake.sequences(first, last)?;
  let ledgers = sequences.len();
  let mut lines = NewFile::create(out.join("transactions.jsonl"))?;
  let mut days: BTreeMap<u32, Day> = BTreeMap::new();
  let mut chain = Chain::default();
  let (mut transactions, mut differences) = (0usize, 0usize);
  let mut found = std::pin::pin!(reader.ledgers(sequences.into_iter()));
  while let Some(ledger) = found.next().await {
    let ledger = ledger?;
    chain.extend(&ledger)?;
    for (place, transaction) in ledger.transactions.iter().enumerate() {
      lines.write(&transaction_line(ledger.sequence, place, transaction))?;
    }
    transactions = transactions.saturating_add(ledger.transactions.len());
    days
      .entry(day_of(ledger.close_time))
      .or_default()
      .add(&ledger);
    ledger.log_differences();
    differences = differences.saturating_add(ledger.differences.len());
  }
  lines.finish()?;
  let mut lines = NewFile::create(out.join("days.jsonl"))?;
  for (day, sums) in &days {
    lines.write(&day_lines(&day_name(*day)?, sums))?;
  }
  lines.finish()?;
  eprintln!(
    "history: {ledgers} ledgers, {transactions} transactions, {} days, {differences} differences in {:.1?}",
    days.len(),
    started.elapsed()
  );
  Ok(())
}

/// Options of a command as they were given, taken out one by one so that an
/// unknown one is left over.
pub(crate) struct Options<'a> {
  given: Vec<(&'a str, Option<&'a str>)>,
}

impl<'a> Options<'a> {
  // accepts "--name value" and "--name=value"
  pub(crate) fn read(words: &[&'a str]) -> Result<Self> {
    let mut words = words.iter().flat_map(|word| {
      let parts = if word.starts_with("--") { 2 } else { 1 };
      word.splitn(parts, '=')
    });
    let mut given = Vec::new();
    while let Some(word) = words.next() {
      let name = word
        .strip_prefix("--")
        .ok_or_else(|| Error::Usage(format!("{word} is not an option")))?;
      if SWITCHES.contains(&name) {
        given.push((name, None));
        continue;
      }
      let value = words
        .next()
        .ok_or_else(|| Error::Usage(format!("--{name} needs a value")))?;
      given.push((name, Some(value)));
    }
    Ok(Self { given })
  }

  fn take(&mut self, name: &str) -> Option<(&'a str, Option<&'a str>)> {
    let position = self.given.iter().position(|(known, _)| *known == name)?;
    Some(self.given.remove(position))
  }

  fn text(&mut self, name: &str) -> Option<&'a str> {
    self.take(name).and_then(|(_, value)| value)
  }

  pub(crate) fn path(&mut self, name: &str) -> Option<PathBuf> {
    self.text(name).map(PathBuf::from)
  }

  fn switch(&mut self, name: &str) -> bool {
    self.take(name).is_some()
  }

  pub(crate) fn number(&mut self, name: &str) -> Result<Option<u32>> {
    let value = self.text(name).map(str::parse).transpose();
    value.map_err(|_| Error::Usage(format!("--{name} needs a number")))
  }

  fn count(&mut self, name: &str) -> Result<Option<usize>> {
    let number = self.number(name)?;
    if number == Some(0) {
      return Err(Error::Usage(format!("--{name} must be above 0")));
    }
    Ok(number.and_then(|number| usize::try_from(number).ok()))
  }

  pub(crate) fn finish(self) -> Result<()> {
    match self.given.first() {
      Some((name, _)) => Err(Error::Usage(format!(
        "unknown option --{name}\nusage:\n{USAGE}"
      ))),
      None => Ok(()),
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;

  #[test]
  fn a_list_of_chunks_becomes_ledgers() {
    let spans = chunks("0,1033,3-4").unwrap();
    let ledgers: Vec<(u32, u32)> = spans.iter().map(|span| (span.first, span.last)).collect();
    let wanted = [
      (2, 63_999),
      (66_112_000, 66_175_999),
      (192_000, 255_999),
      (256_000, 319_999),
    ];
    assert_eq!(ledgers, wanted);
    for wrong in ["", "a", "1-", "5-4", "1,,2", "99999999"] {
      assert!(chunks(wrong).is_err(), "{wrong}");
    }
  }

  #[tokio::test]
  async fn merge_and_follow_need_an_index() {
    let folder = Folder::create();
    let folder = folder.path().to_str().unwrap();
    for command in ["merge", "follow"] {
      for (words, wanted) in [
        (vec![command], "--dir is missing"),
        (
          vec![command, "--dir", folder, "--chunks", "1"],
          "unknown option --chunks",
        ),
        (vec![command, "--dir", folder], "holds no index"),
      ] {
        let error = run(&words).await.unwrap_err().to_string();
        assert!(error.contains(wanted), "{error}");
      }
    }
  }

  #[test]
  fn options_are_taken_one_by_one_and_unknown_ones_refused() {
    let words = ["--dir", "x=y", "--separate", "--threads=3"];
    let mut options = Options::read(&words).unwrap();
    assert!(options.switch("separate"));
    assert_eq!(options.path("dir"), Some(PathBuf::from("x=y")));
    assert!(options.finish().is_err());
    assert!(Options::read(&["--dir"]).is_err());
    assert!(Options::read(&["dir"]).is_err());
    let mut options = Options::read(&["--threads", "0"]).unwrap();
    assert!(options.count("threads").is_err());
  }
}
