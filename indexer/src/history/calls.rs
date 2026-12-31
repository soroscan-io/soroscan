use std::io::{BufWriter, Write};
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use foldhash::HashMap;

use crate::args::hex;
use crate::error::{Error, Result, ledger_error};
use crate::history::arguments::{ArgumentReader, CallKey};
use crate::history::coverage::{covering, names_of};
use crate::history::csv;
use crate::history::dictionary::Dictionaries;
use crate::history::file::at;
use crate::history::manifest::{Manifest, Segment};
use crate::history::model::{Address, Kind};
use crate::history::rows::{Position, ROWS_PER_BLOCK, RowReader, StoredRow};
use crate::history::stream::Items;

// Kept calls lie sorted by contract, their lines are sorted by ledger. With so
// many calls at a time each of their blocks is read once.
const CALLS_AT_ONCE: usize = 100_000;

/// How many lines `write` made and what stands in them.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Written {
  pub lines: u64,
  pub succeeded: u64,
  pub failed: u64,
  /// Calls of an account as if it were a contract. They are in no line.
  pub without_contract: u64,
}

/// Prints the calls of these ledgers, and how many there are to the log.
pub fn print(folder: &Path, first: u32, last: u32) -> Result<()> {
  let mut out = BufWriter::with_capacity(1 << 20, std::io::stdout().lock());
  let written = write(folder, first, last, &mut out)?;
  out.flush().map_err(at(Path::new("standard output")))?;
  let Written {
    lines,
    succeeded,
    failed,
    without_contract,
  } = written;
  eprintln!(
    "history: {lines} lines, {succeeded} calls succeeded and {failed} failed, {without_contract} more named an account as the contract"
  );
  Ok(())
}

/// Writes a line for every ledger, contract and function that a transaction
/// called itself: `ledger,contract,function,succeeded,failed`, sorted by the
/// first three as bytes. The contract is in hex, and the function has the bytes
/// that the transaction gave, which are not always text.
pub fn write(folder: &Path, first: u32, last: u32, out: &mut impl Write) -> Result<Written> {
  let manifest = Manifest::existing(folder)?;
  let segments = covering(&manifest, first, last)?;
  let mut written = Written::default();
  for sharing in segments.chunk_by(|_, _| !manifest.separate) {
    let mut lines = Lines {
      names: names_of(folder, &manifest, sharing)?,
      contracts: HashMap::default(),
      functions: HashMap::default(),
      open: HashMap::default(),
      written,
      out: &mut *out,
    };
    for segment in sharing {
      lines.add_segment(folder, segment, first, last)?;
    }
    written = lines.written;
  }
  Ok(written)
}

/// Prints the calls of these ledgers of which hash, fee and arguments are kept,
/// and how many there are to the log.
pub fn print_kept(folder: &Path, first: u32, last: u32) -> Result<()> {
  let mut out = BufWriter::with_capacity(1 << 20, std::io::stdout().lock());
  let lines = write_kept(folder, first, last, CALLS_AT_ONCE, &mut out)?;
  out.flush().map_err(at(Path::new("standard output")))?;
  eprintln!("history: {lines} calls with hash, fee and arguments");
  Ok(())
}

/// Writes a line for each of them and tells how many there were:
/// `ledger,contract,function,hash,fee,arguments`, in the order of the ledger.
/// Contract and hash are in hex, and the arguments are XDR in base64.
pub fn write_kept(
  folder: &Path,
  first: u32,
  last: u32,
  calls_at_once: usize,
  out: &mut impl Write,
) -> Result<u64> {
  let manifest = Manifest::existing(folder)?;
  let mut lines = 0u64;
  for sharing in covering(&manifest, first, last)?.chunk_by(|_, _| !manifest.separate) {
    let names = names_of(folder, &manifest, sharing)?;
    for segment in sharing {
      let reader = segment.open(folder, ArgumentReader::open)?;
      let rows = segment.open(folder, RowReader::open)?;
      let mut calls = Vec::new();
      for row in rows_of(&rows, first, last)? {
        let (row, stored) = row?;
        if let Some(contract) = stored.called() {
          calls.push((CallKey { contract, row }, stored));
        }
        if calls.len() >= calls_at_once {
          lines = lines.saturating_add(write_found(&mut calls, &reader, &names, out)?);
        }
      }
      lines = lines.saturating_add(write_found(&mut calls, &reader, &names, out)?);
    }
  }
  Ok(lines)
}

fn write_found(
  calls: &mut Vec<(CallKey, StoredRow)>,
  reader: &ArgumentReader,
  names: &Dictionaries,
  out: &mut impl Write,
) -> Result<u64> {
  calls.sort_unstable_by_key(|(key, _)| *key);
  let mut finder = reader.finder();
  let mut lines = Vec::new();
  for (key, row) in calls.drain(..) {
    let Some(call) = finder.find(key)? else {
      continue;
    };
    let contract = contract_name(names.addresses.get(key.contract)?)?;
    let function = names.functions.get(function_of(&row)?)?;
    let arguments = call.xdr(|id| names.addresses.get(id))?;
    let (hash, arguments) = (hex(&call.hash), STANDARD.encode(arguments));
    let mut line = format!("{},{contract},", row.position.ledger).into_bytes();
    csv::field(&mut line, &function.0);
    line.extend(format!(",{hash},{},{arguments}\n", call.fee).as_bytes());
    lines.push((key.row, line));
  }
  lines.sort_unstable();
  for (_, line) in &lines {
    let written = out.write_all(line);
    written.map_err(at(Path::new("standard output")))?;
  }
  Ok(u64::try_from(lines.len()).unwrap_or(u64::MAX))
}

// with their numbers
pub(super) fn rows_of(
  reader: &RowReader,
  first: u32,
  last: u32,
) -> Result<impl Iterator<Item = Result<(u32, StoredRow)>>> {
  let before = |ledger| reader.rows_before(Position { ledger, place: 0 });
  let start = before(first)?;
  let end = last.checked_add(1).map_or(Ok(reader.rows()), before)?;
  let block = start / ROWS_PER_BLOCK;
  let blocks = end.div_ceil(ROWS_PER_BLOCK).saturating_sub(block);
  let rows = Items::new(blocks, move |next| reader.block(block.saturating_add(next)));
  let read = block.saturating_mul(ROWS_PER_BLOCK);
  let rows = (read..end).zip(rows).skip(start.saturating_sub(read));
  Ok(rows.map(|(number, row)| Ok((u32::try_from(number).unwrap_or(u32::MAX), row?))))
}

pub(super) fn function_of(row: &StoredRow) -> Result<u32> {
  let missing = || ledger_error(row.position.ledger, "a call names no function");
  row.shape.function.ok_or_else(missing)
}

#[derive(Default, Clone, Copy)]
struct Outcomes {
  succeeded: u64,
  failed: u64,
}

struct Lines<'a, W> {
  names: Dictionaries,
  // names that were asked for before, by id
  contracts: HashMap<u32, String>,
  functions: HashMap<u32, Vec<u8>>,
  // the counts of the ledger that is being read, by contract and function
  open: HashMap<(u32, u32), Outcomes>,
  written: Written,
  out: &'a mut W,
}

impl<W: Write> Lines<'_, W> {
  fn add_segment(&mut self, folder: &Path, segment: &Segment, first: u32, last: u32) -> Result<()> {
    let rows = segment.open(folder, RowReader::open)?;
    let mut ledger = first;
    for row in rows_of(&rows, first, last)? {
      let (_, row) = row?;
      if row.position.ledger != ledger {
        self.close(ledger)?;
        ledger = row.position.ledger;
      }
      self.add(&row)?;
    }
    self.close(ledger)
  }

  fn add(&mut self, row: &StoredRow) -> Result<()> {
    let Some(contract) = row.called() else {
      if row.shape.kind == Kind::ContractCall.code() {
        self.written.without_contract = self.written.without_contract.saturating_add(1);
      }
      return Ok(());
    };
    let outcomes = self.open.entry((contract, function_of(row)?));
    let outcomes = outcomes.or_default();
    let count = if row.shape.succeeded {
      &mut outcomes.succeeded
    } else {
      &mut outcomes.failed
    };
    *count = count.saturating_add(1);
    Ok(())
  }

  /// Writes the lines of a ledger whose rows were all read.
  fn close(&mut self, ledger: u32) -> Result<()> {
    let mut lines = Vec::with_capacity(self.open.len());
    for ((contract, function), outcomes) in self.open.drain() {
      let contract = match self.contracts.get(&contract) {
        Some(name) => name.clone(),
        None => {
          let name = contract_name(self.names.addresses.get(contract)?)?;
          self.contracts.insert(contract, name.clone());
          name
        }
      };
      let function = match self.functions.get(&function) {
        Some(name) => name.clone(),
        None => {
          let name = self.names.functions.get(function)?.0;
          self.functions.insert(function, name.clone());
          name
        }
      };
      lines.push((contract, function, outcomes));
    }
    // digits of hex sort like the bytes they stand for
    lines.sort_unstable_by(|one, other| (&one.0, &one.1).cmp(&(&other.0, &other.1)));
    let mut text = Vec::new();
    for (contract, function, Outcomes { succeeded, failed }) in &lines {
      text.extend(format!("{ledger},{contract},").as_bytes());
      csv::field(&mut text, function);
      text.extend(format!(",{succeeded},{failed}\n").as_bytes());
      self.written.lines = self.written.lines.saturating_add(1);
      self.written.succeeded = self.written.succeeded.saturating_add(*succeeded);
      self.written.failed = self.written.failed.saturating_add(*failed);
    }
    let written = self.out.write_all(&text);
    written.map_err(at(Path::new("standard output")))
  }
}

fn contract_name(address: Address) -> Result<String> {
  Ok(hex(&contract_of(address)?))
}

pub(super) fn contract_of(address: Address) -> Result<[u8; 32]> {
  match address {
    Address::Contract(id) => Ok(id),
    Address::Account(_) | Address::Pool(_) => {
      let reason = format!("a row says that {address} was called as a contract");
      Err(Error::Unexpected(reason))
    }
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::sample::{ledgers, some_ledgers, store};
  use proptest::prelude::*;
  use std::collections::BTreeMap;

  fn found(folder: &Folder, first: u32, last: u32) -> Result<(String, Written)> {
    let mut out = Vec::new();
    let written = write(folder.path(), first, last, &mut out)?;
    Ok((String::from_utf8_lossy(&out).into_owned(), written))
  }

  fn found_kept(folder: &Folder, first: u32, last: u32, calls_at_once: usize) -> (String, u64) {
    let mut out = Vec::new();
    let lines = write_kept(folder.path(), first, last, calls_at_once, &mut out).unwrap();
    (String::from_utf8_lossy(&out).into_owned(), lines)
  }

  // the simplest way to list them; no contract has so many calls that one is left out
  fn wanted_kept(ledgers: &[LedgerFacts], first: u32, last: u32) -> (String, u64) {
    let mut out = Vec::new();
    let mut lines = 0;
    let inside = |ledger: &&LedgerFacts| (first..=last).contains(&ledger.sequence);
    for ledger in ledgers.iter().filter(inside) {
      for transaction in &ledger.transactions {
        let row = &transaction.row;
        let (Some(Address::Contract(contract)), Some(arguments)) =
          (row.other, &transaction.arguments)
        else {
          continue;
        };
        let (hash, fee) = (hex(&transaction.hash), transaction.fee);
        out.extend(format!("{},{},", ledger.sequence, hex(&contract)).as_bytes());
        csv::field(&mut out, row.function.as_ref().unwrap());
        out.extend(format!(",{hash},{fee},{}\n", STANDARD.encode(arguments)).as_bytes());
        lines += 1;
      }
    }
    (String::from_utf8_lossy(&out).into_owned(), lines)
  }

  // the simplest way to count them
  fn wanted(ledgers: &[LedgerFacts], first: u32, last: u32) -> (String, Written) {
    let mut groups: BTreeMap<(u32, [u8; 32], Vec<u8>), [u64; 2]> = BTreeMap::new();
    let mut written = Written::default();
    let inside = |ledger: &&LedgerFacts| (first..=last).contains(&ledger.sequence);
    for ledger in ledgers.iter().filter(inside) {
      let rows = ledger
        .transactions
        .iter()
        .map(|transaction| &transaction.row);
      for row in rows.filter(|row| row.kind == Kind::ContractCall) {
        let Some(Address::Contract(contract)) = row.other else {
          written.without_contract += 1;
          continue;
        };
        let function = row.function.clone().unwrap();
        let group = groups.entry((ledger.sequence, contract, function));
        group.or_default()[usize::from(!row.succeeded)] += 1;
      }
    }
    let mut out = Vec::new();
    for ((ledger, contract, function), [succeeded, failed]) in groups {
      out.extend(format!("{ledger},{},", hex(&contract)).as_bytes());
      csv::field(&mut out, &function);
      out.extend(format!(",{succeeded},{failed}\n").as_bytes());
      written.lines += 1;
      written.succeeded += succeeded;
      written.failed += failed;
    }
    (String::from_utf8_lossy(&out).into_owned(), written)
  }

  #[test]
  fn blocks_and_segments_leave_no_seam() {
    let ledgers = some_ledgers();
    let (first, second) = ledgers.split_at(ledgers.len() / 2);
    for separate in [false, true] {
      let folder = Folder::create();
      store(folder.path(), &[first, second], separate);
      let [start, end] = [&ledgers[0], &ledgers[ledgers.len() - 1]].map(|ledger| ledger.sequence);
      let whole = found(&folder, start, end).unwrap();
      assert_eq!(whole, wanted(&ledgers, start, end));
      let kept = found_kept(&folder, start, end, 50);
      assert_eq!(kept, wanted_kept(&ledgers, start, end));
      assert!(kept.1 > 200, "{}", kept.1);
      let Written {
        succeeded,
        failed,
        without_contract,
        ..
      } = whole.1;
      assert!(
        succeeded.min(failed).min(without_contract) > 10,
        "{whole:?}"
      );
      assert!(whole.0.contains(",\"\","), "{}", whole.0);
      for ledger in start..=end {
        let one = found(&folder, ledger, ledger).unwrap();
        assert_eq!(one, wanted(&ledgers, ledger, ledger));
        let kept = found_kept(&folder, ledger, ledger, usize::MAX);
        assert_eq!(kept, wanted_kept(&ledgers, ledger, ledger));
      }
    }
  }

  #[test]
  fn a_range_that_is_not_there_in_full_is_refused() {
    let ledgers = some_ledgers();
    let folder = Folder::create();
    assert!(found(&folder, 2, 3).is_err());
    let (first, rest) = ledgers.split_at(1);
    let (_, last) = rest.split_at(1);
    store(folder.path(), &[first, last], false);
    let [start, end] = [&ledgers[0], &ledgers[ledgers.len() - 1]].map(|ledger| ledger.sequence);
    for (from, to) in [(start, end), (start - 1, start), (end, end + 1)] {
      let error = found(&folder, from, to).unwrap_err().to_string();
      assert!(error.contains("the index has no ledger"), "{error}");
    }
    assert!(found(&folder, start, start).is_ok());
    assert!(found(&folder, start + 2, end).is_ok());
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(16))]
    #[test]
    fn any_range_gives_what_its_ledgers_say(
      ledgers in ledgers(),
      separate in any::<bool>(),
      ends in any::<[prop::sample::Index; 2]>(),
      calls_at_once in 1usize..200,
    ) {
      let folder = Folder::create();
      let (one, other) = ledgers.split_at(ledgers.len() / 3);
      store(folder.path(), &[one, other], separate);
      let mut ends = ends.map(|end| ledgers[end.index(ledgers.len())].sequence);
      ends.sort_unstable();
      let [first, last] = ends;
      prop_assert_eq!(found(&folder, first, last).unwrap(), wanted(&ledgers, first, last));
      let kept = found_kept(&folder, first, last, calls_at_once);
      prop_assert_eq!(kept, wanted_kept(&ledgers, first, last));
    }
  }
}
