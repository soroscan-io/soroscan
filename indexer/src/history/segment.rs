use std::path::Path;

use crate::error::{Error, Result};
use crate::history::arguments::ArgumentWriter;
use crate::history::blocks::Part;
use crate::history::chunk::{Finished, Item, StoredUse};
use crate::history::file::Seal;
use crate::history::lists::{self, Entry, Mention};
use crate::history::lives::LifeWriter;
use crate::history::rows::ROWS_PER_BLOCK;
use crate::history::{days, figures, hashes, rows};

/// Writes all parts of a segment. They count for nothing until the manifest
/// names them.
pub fn write(folder: &Path, content: &Finished) -> Result<Vec<(Part, Seal)>> {
  let first = content.first_ledger;
  let ledgers = u32::try_from(content.figures.len()).unwrap_or(u32::MAX);
  let count = u64::try_from(content.hashes.len()).unwrap_or(u64::MAX);
  let hashes = content.hashes.iter().copied().map(Ok);
  let rows = || content.items().map(|item| Ok(item.row));
  let figures = || content.figures.iter().copied().map(Ok);
  let mut seals = vec![
    (
      Part::Hashes,
      hashes::write(folder, first, ledgers, count, hashes)?,
    ),
    (
      Part::Rows,
      rows::write(folder, first, content.bounds, rows)?,
    ),
    (Part::Arguments, write_arguments(folder, content)?),
    (Part::Ledgers, figures::write(folder, first, figures)?),
    (Part::Days, days::write(folder, first, &content.days)?),
  ];
  seals.extend(write_lists(folder, content)?);
  if !content.lives.is_empty() {
    seals.push((Part::Lives, write_lives(folder, content)?));
  }
  Ok(seals)
}

fn write_arguments(folder: &Path, content: &Finished) -> Result<Seal> {
  let mut writer = ArgumentWriter::create(folder, content.first_ledger)?;
  for (key, call) in &content.calls {
    writer.push(*key, call)?;
  }
  writer.finish()
}

fn write_lives(folder: &Path, content: &Finished) -> Result<Seal> {
  let mut writer = LifeWriter::create(folder, content.first_ledger)?;
  for lives in &content.lives {
    writer.push(lives)?;
  }
  writer.finish()
}

fn write_lists(folder: &Path, content: &Finished) -> Result<Vec<(Part, Seal)>> {
  let mut entries = ListEntries::default();
  for (number, item) in content.items().enumerate() {
    entries.add(number, &item)?;
  }
  entries.end_block();
  let ListEntries {
    mut accounts,
    mut contracts,
    mut tokens,
    ..
  } = entries;
  accounts.sort_unstable();
  let accounts_seal = write_list(folder, content, Part::Accounts, || {
    let mut left_out = content.left_out.iter().peekable();
    accounts.iter().map(move |entry| {
      let own = left_out.next_if(|(id, _)| *id == entry.id());
      (*entry, None, own.map_or(0, |(_, count)| *count))
    })
  })?;
  drop(accounts);
  contracts.sort_unstable();
  let contracts_seal = write_list(folder, content, Part::Contracts, || {
    contracts
      .iter()
      .map(|(entry, note)| (*entry, Some(*note), 0))
  })?;
  tokens.sort_unstable();
  let tokens_seal = write_list(folder, content, Part::Tokens, || {
    tokens.iter().map(|entry| (*entry, None, 0))
  })?;
  Ok(vec![accounts_seal, contracts_seal, tokens_seal])
}

fn write_list<I: Iterator<Item = (Entry, Option<u32>, u32)>>(
  folder: &Path,
  content: &Finished,
  part: Part,
  entries: impl Fn() -> I,
) -> Result<(Part, Seal)> {
  let rows = u32::try_from(content.counts.rows).unwrap_or(u32::MAX);
  let mentions = || {
    entries().map(|(entry, note, left_out)| {
      Ok(Mention {
        entry,
        note,
        left_out,
      })
    })
  };
  let seal = lists::write(folder, part, content.first_ledger, rows, mentions)?;
  Ok((part, seal))
}

/// What a list says about a contract that did not run as the called one.
pub fn note_of(used: &StoredUse) -> u32 {
  (used.function << 1) | u32::from(used.direct)
}

#[derive(Default)]
struct ListEntries {
  accounts: Vec<Entry>,
  contracts: Vec<(Entry, u32)>,
  tokens: Vec<Entry>,
  // ids that stand in the rows of this block, which are entered at its end
  block: u32,
  standing_accounts: Vec<u32>,
  standing_contracts: Vec<u32>,
  standing_tokens: Vec<u32>,
}

impl ListEntries {
  fn add(&mut self, number: usize, item: &Item) -> Result<()> {
    let row = u32::try_from(number)
      .ok()
      .filter(|row| *row <= Entry::LARGEST)
      .ok_or_else(|| Error::Unexpected("a segment has too many rows".to_owned()))?;
    let block = u32::try_from(number.checked_div(ROWS_PER_BLOCK).unwrap_or(0)).unwrap_or(0);
    if block != self.block {
      self.end_block();
      self.block = block;
    }
    let standing = item.row.accounts();
    self.standing_accounts.extend(standing.iter().flatten());
    for account in &item.accounts {
      if !standing.contains(&Some(*account)) {
        self.accounts.push(Entry::single(*account, row));
      }
    }
    for used in &item.contracts {
      if used.stands_in(&item.row) {
        self.standing_contracts.push(used.contract);
      } else {
        let entry = Entry::single(used.contract, row);
        self.contracts.push((entry, note_of(used)));
      }
    }
    self
      .standing_tokens
      .extend(item.row.tokens().iter().flatten());
    Ok(())
  }

  fn end_block(&mut self) {
    let block = self.block;
    for id in distinct(&mut self.standing_accounts) {
      self.accounts.push(Entry::block(id, block));
    }
    for id in distinct(&mut self.standing_contracts) {
      self.contracts.push((Entry::block(id, block), 0));
    }
    for id in distinct(&mut self.standing_tokens) {
      self.tokens.push(Entry::block(id, block));
    }
  }
}

/// Takes all ids out of a list, each once.
pub fn distinct(ids: &mut Vec<u32>) -> Vec<u32> {
  ids.sort_unstable();
  ids.dedup();
  std::mem::take(ids)
}
