use std::collections::HashSet;
use std::path::Path;

use crate::error::Result;
use crate::history::blocks::Part;
use crate::history::days::DaysReader;
use crate::history::dictionary::{Dictionaries, PAGE_BYTES};
use crate::history::facts::mark;
use crate::history::manifest::{Manifest, Segment};

const COLUMNS: [&str; 29] = [
  "ledgers",
  "transactions",
  "failed",
  "hashes",
  "rows",
  "account entries",
  "contract entries",
  "token entries",
  "calls with arguments",
  "lives",
  "distinct addresses",
  "failed or idle",
  "newest 20",
  "newest 100",
  "newest 500",
  "differences",
  "flow lines",
  "B hashes",
  "B rows",
  "B accounts",
  "B contracts",
  "B tokens",
  "B args",
  "B ledgers",
  "B days",
  "B lives",
  "B flows in days",
  "B names",
  "B all",
];

const TRANSACTIONS: usize = 1;
const ADDRESSES: usize = 10;
const FLOWS: usize = 16;
const FLOW_BYTES: usize = 26;
const ALL_BYTES: usize = 28;

// columns that divide one number by another
const QUOTIENTS: [(&str, usize, usize); 2] = [
  ("B per transaction", ALL_BYTES, TRANSACTIONS),
  ("B per flow line", FLOW_BYTES, FLOWS),
];

/// A table of what an index holds: a line for each segment and one for all.
/// `B` stands for bytes.
pub fn sizes(folder: &Path) -> Result<String> {
  let manifest = Manifest::existing(folder)?;
  let quotients = QUOTIENTS.map(|(name, _, _)| name);
  let header = ["segment"].iter().chain(&COLUMNS).chain(&quotients);
  let mut lines = vec![header.map(|name| (*name).to_owned()).collect()];
  let mut all = [0u64; COLUMNS.len()];
  let mut pages = [0; 3];
  for segment in &manifest.segments {
    let before = if manifest.separate { [0; 3] } else { pages };
    pages = segment.pages();
    let days = DaysReader::open(&segment.folder(folder), segment.first_ledger)?;
    let numbers = numbers(segment, before, days.flow_size());
    for (sum, number) in all.iter_mut().zip(numbers) {
      *sum = sum.saturating_add(number);
    }
    let name = format!("{}-{}", segment.first_ledger, segment.last_ledger);
    lines.push(cells(name, numbers));
  }
  if let Some(slot) = all.get_mut(ADDRESSES) {
    *slot = distinct_addresses(folder, &manifest)?;
  }
  lines.push(cells("all".to_owned(), all));
  Ok(aligned(&lines))
}

fn numbers(
  segment: &Segment,
  pages_before: [u32; 3],
  (flows, flow_bytes): (u64, u64),
) -> [u64; COLUMNS.len()] {
  let bytes = |part: Part| segment.files.get(part.name()).map_or(0, |file| file.bytes);
  let new_pages = segment.pages().into_iter().zip(pages_before);
  let names = new_pages
    .map(|(pages, before)| u64::from(pages.saturating_sub(before)))
    .fold(0, u64::saturating_add)
    .saturating_mul(PAGE_BYTES);
  let all = Part::ALL
    .map(bytes)
    .into_iter()
    .fold(names, u64::saturating_add);
  let counts = &segment.counts;
  [
    counts.ledgers,
    counts.transactions,
    counts.failed,
    counts.hashes,
    counts.rows,
    counts.account_entries,
    counts.contract_entries,
    counts.token_entries,
    counts.calls_with_arguments,
    counts.lives,
    counts.addresses,
    counts.newest_only,
    counts.newest_20,
    counts.newest_100,
    counts.newest_500,
    counts.differences,
    flows,
    bytes(Part::Hashes),
    bytes(Part::Rows),
    bytes(Part::Accounts),
    bytes(Part::Contracts),
    bytes(Part::Tokens),
    bytes(Part::Arguments),
    bytes(Part::Ledgers),
    bytes(Part::Days),
    bytes(Part::Lives),
    flow_bytes,
    names,
    all,
  ]
}

fn cells(name: String, numbers: [u64; COLUMNS.len()]) -> Vec<String> {
  let mut cells = vec![name];
  cells.extend(numbers.iter().map(u64::to_string));
  let number = |place: usize| numbers.get(place).copied().unwrap_or(0);
  let quotients = QUOTIENTS.map(|(_, over, under)| quotient(number(over), number(under)));
  cells.extend(quotients);
  cells
}

// with two decimals
fn quotient(bytes: u64, items: u64) -> String {
  let Some(hundredths) = bytes.saturating_mul(100).checked_div(items) else {
    return "-".to_owned();
  };
  format!("{}.{:02}", hundredths / 100, hundredths % 100)
}

// segments with dictionaries of their own share many addresses
fn distinct_addresses(folder: &Path, manifest: &Manifest) -> Result<u64> {
  let mut seen = HashSet::new();
  let last = manifest.segments.len().saturating_sub(1);
  for (place, segment) in manifest.segments.iter().enumerate() {
    if manifest.separate || place == last {
      let names = manifest.names_folder(folder, &segment.folder(folder));
      let names = Dictionaries::open(&names, segment.pages())?;
      names.addresses.for_each(|_, address| {
        seen.insert(mark(&address));
      })?;
    }
  }
  Ok(u64::try_from(seen.len()).unwrap_or(u64::MAX))
}

fn aligned(lines: &[Vec<String>]) -> String {
  let mut widths = vec![0; lines.first().map_or(0, Vec::len)];
  for line in lines {
    for (width, cell) in widths.iter_mut().zip(line) {
      *width = cell.len().max(*width);
    }
  }
  let mut out = String::new();
  for line in lines {
    let cells = line.iter().zip(&widths);
    let cells: Vec<String> = cells
      .map(|(cell, width)| format!("{cell:>width$}"))
      .collect();
    out.push_str(&cells.join("  "));
    out.push('\n');
  }
  out
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::dump::day_of;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::sample::{addresses, some_ledgers, store};

  // the numbers of a line by the names of their columns
  fn line(table: &str, number: usize) -> Vec<(String, u64)> {
    let cells = |line: &str| {
      let cells = line.split("  ").map(|cell| cell.trim().to_owned());
      cells.filter(|cell| !cell.is_empty()).collect::<Vec<_>>()
    };
    let lines: Vec<Vec<String>> = table.lines().map(cells).collect();
    let named = lines[0].iter().zip(&lines[number]);
    let numbers = named.filter_map(|(name, cell)| Some((name.clone(), cell.parse().ok()?)));
    numbers.collect()
  }

  fn flow_lines(ledgers: &[LedgerFacts]) -> usize {
    let of_ledger = |ledger: &LedgerFacts| {
      let day = day_of(ledger.close_time);
      let holdings = ledger.flows.iter().map(move |(holding, _)| (day, *holding));
      holdings.collect::<Vec<_>>()
    };
    let lines: HashSet<_> = ledgers.iter().flat_map(of_ledger).collect();
    lines.len()
  }

  #[test]
  fn the_last_line_adds_up_what_is_on_disk() {
    let ledgers = some_ledgers();
    let (first, second) = ledgers.split_at(ledgers.len() / 2);
    for separate in [false, true] {
      let folder = Folder::create();
      store(folder.path(), &[first, second], separate);
      let table = sizes(folder.path()).unwrap();
      assert_eq!(table.lines().count(), 4);
      let [one, other, all] = [1, 2, 3].map(|number| line(&table, number));
      for (place, (name, sum)) in all.iter().enumerate() {
        if name == "distinct addresses" {
          assert_eq!(usize::try_from(*sum).unwrap(), addresses().len());
        } else {
          assert_eq!(*sum, one[place].1 + other[place].1, "{name}");
        }
      }
      let flows = u64::try_from(flow_lines(first) + flow_lines(second)).unwrap();
      assert!(all.contains(&("flow lines".to_owned(), flows)), "{all:?}");
      let files = folder.files().into_iter();
      let parts = files.filter(|(path, _)| !path.ends_with("manifest.json"));
      let bytes: usize = parts.map(|(_, bytes)| bytes.len()).sum();
      let wanted = ("B all".to_owned(), u64::try_from(bytes).unwrap());
      assert!(all.contains(&wanted), "{wanted:?} {all:?}");
    }
  }
}
