use std::collections::HashSet;
use std::ops::RangeInclusive;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use crate::error::{Error, Result, ledger_error};
use crate::history::arguments::{ArgumentReader, CallFinder, CallKey};
use crate::history::blocks::Part;
use crate::history::coverage::covering;
use crate::history::dictionary::{Dictionaries, Function};
use crate::history::figures::FiguresReader;
use crate::history::hashes::HashReader;
use crate::history::life_index::LifeIndex;
use crate::history::lists::ListReader;
use crate::history::manifest::{Manifest, Segment};
use crate::history::model::{Address, Amount, ContractUse, Kind, Row, Side, Token};
use crate::history::rows::{
  AmountForm, Other, Position, ROWS_PER_BLOCK, RowReader, ShapeSide, StoredRow,
};
use crate::history::walk::{Found, Walk};

/// Whose history to read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Subject {
  /// Also a contract, for the transactions in which it held or got something.
  Account(Address),
  /// The transactions in which this contract ran.
  Contract([u8; 32]),
  Token(Token),
}

/// What is kept of a direct call beside its row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptCall {
  /// Of the transaction, for a fee bump of the outer one.
  pub hash: [u8; 32],
  /// In stroops, what the transaction paid in the end.
  pub fee: i64,
  /// XDR of the argument list.
  pub arguments: Vec<u8>,
}

/// A transaction as a history shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
  pub position: Position,
  pub row: Row,
  /// In the history of a contract: the first function called on it.
  pub contract_use: Option<ContractUse>,
  /// In the history of a contract, for one of its newest direct calls. For
  /// the others all of this stands in the ledger.
  pub call: Option<KeptCall>,
}

/// Which calls of a contract to look for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CallSearch {
  pub contract: [u8; 32],
  pub function: Option<Vec<u8>>,
  pub first_ledger: u32,
  pub before: Position,
}

/// A call that a transaction made itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Call {
  pub position: Position,
  /// Of the ledger, in seconds since 1970.
  pub close_time: u64,
  pub function: Vec<u8>,
  /// None for a call that is not among the newest of its contract.
  pub kept: Option<KeptCall>,
}

/// Calls that a search found, the newest first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FoundCalls {
  pub calls: Vec<Call>,
  /// Where to go on when the time was over.
  pub stopped_before: Option<Position>,
}

/// How many calls a ledger has, and of how many contracts and functions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CallCounts {
  pub calls: usize,
  pub contracts: usize,
  pub functions: usize,
}

/// Reads a finished index. What a build adds later is not seen, so that
/// every page of a history rests on the same ledgers.
pub struct Index {
  manifest: Manifest,
  shelves: Vec<Shelf>,
  lives: LifeIndex,
  first_ledger: u32,
  last_ledger: u32,
  last_close_time: u64,
}

impl Index {
  pub fn open(folder: &Path) -> Result<Self> {
    Self::open_as(Manifest::existing(folder)?, folder, None)
  }

  /// Shares the segments that `known` has open already.
  // A merge can delete segments before all their files are open. The manifest
  // names others by then, and each try needs a newer one, so this ends.
  pub fn open_as(mut manifest: Manifest, folder: &Path, known: Option<&Self>) -> Result<Self> {
    loop {
      let opened = Self::of(&manifest, folder, known);
      if opened.is_ok() {
        return opened;
      }
      let newest = Manifest::existing(folder)?;
      if newest == manifest {
        return opened;
      }
      manifest = newest;
    }
  }

  fn of(manifest: &Manifest, folder: &Path, known: Option<&Self>) -> Result<Self> {
    let segments = manifest.segments.as_slice();
    let (Some(first), Some(last)) = (segments.first(), segments.last()) else {
      let reason = format!("the index in {} has no ledger", folder.display());
      return Err(Error::Usage(reason));
    };
    let (first_ledger, last_ledger) = (first.first_ledger, last.last_ledger);
    covering(manifest, first_ledger, last_ledger)?;
    let shelves = segments.chunk_by(|_, _| !manifest.separate);
    let shelves = shelves.map(|segments| Shelf::open(folder, manifest, segments, known));
    let mut index = Self {
      shelves: shelves.collect::<Result<_>>()?,
      lives: LifeIndex::open(folder, manifest)?,
      manifest: manifest.clone(),
      first_ledger,
      last_ledger,
      last_close_time: 0,
    };
    index.last_close_time = index.close_time(last_ledger)?;
    Ok(index)
  }

  /// What it was opened from.
  pub fn manifest(&self) -> &Manifest {
    &self.manifest
  }

  /// It has every ledger from this one to the last one.
  pub fn first_ledger(&self) -> u32 {
    self.first_ledger
  }

  pub fn last_ledger(&self) -> u32 {
    self.last_ledger
  }

  pub fn last_close_time(&self) -> u64 {
    self.last_close_time
  }

  pub fn lives(&self) -> &LifeIndex {
    &self.lives
  }

  fn segments(&self) -> impl DoubleEndedIterator<Item = &Arc<SegmentReader>> {
    self.shelves.iter().flat_map(|shelf| &shelf.segments)
  }

  // files never change, so the same entry in the manifest means the same bytes
  fn opened(&self, segment: &Segment) -> Option<Arc<SegmentReader>> {
    let mut known = self.manifest.segments.iter().zip(self.segments());
    let (_, opened) = known.find(|(known, _)| *known == segment)?;
    Some(Arc::clone(opened))
  }

  fn segment_of(&self, ledger: u32) -> Option<&Arc<SegmentReader>> {
    let mut segments = self.segments();
    segments.find(|segment| segment.ledgers().contains(&ledger))
  }

  /// When a ledger closed, in seconds since 1970.
  pub fn close_time(&self, ledger: u32) -> Result<u64> {
    let segment = self.segment_of(ledger);
    let segment = segment.ok_or_else(|| ledger_error(ledger, "is not in the index"))?;
    segment.close_time(ledger)
  }

  /// The first ledger that closed at this time or later. When there is none,
  /// the one after the last.
  pub fn first_since(&self, time: u64) -> Result<u32> {
    let segments = self.segments();
    let started = segments.take_while(|segment| segment.figures.starts_before(time));
    let Some(segment) = started.last() else {
      return Ok(self.first_ledger);
    };
    let before = segment.figures.closed_before(time)?;
    Ok(segment.first_ledger.saturating_add(before))
  }

  /// Ledgers that may hold a transaction with this hash. Each has to be
  /// asked, because the index keeps only the start of a hash.
  pub fn ledgers(&self, hash: &[u8; 32]) -> Result<Vec<u32>> {
    let mut found = Vec::new();
    for segment in self.shelves.iter().flat_map(|shelf| &shelf.segments) {
      found.extend(segment.hashes.finder().ledgers(hash)?);
    }
    Ok(found)
  }

  /// Transactions before a position, the newest first. The position of the
  /// last one gives the next page.
  pub fn page(&self, subject: &Subject, before: Position, limit: usize) -> Result<Vec<Listed>> {
    let mut page = Vec::new();
    for shelf in self.shelves.iter().rev() {
      shelf.add_to(&mut page, subject, before, limit)?;
    }
    Ok(page)
  }

  /// The oldest transaction that has a row.
  pub fn first(&self, subject: &Subject) -> Result<Option<Listed>> {
    for shelf in &self.shelves {
      if let Some(first) = shelf.first(subject)? {
        return Ok(Some(first));
      }
    }
    Ok(None)
  }

  /// How many transactions have no row, counted for the source of their main
  /// operation. Whoever only sent or paid for one has no row either, uncounted.
  pub fn left_out(&self, address: &Address) -> Result<u64> {
    let mut count = 0u64;
    for shelf in &self.shelves {
      let Some(id) = shelf.names.addresses.id(address)? else {
        continue;
      };
      for segment in &shelf.segments {
        count = count.saturating_add(segment.accounts.left_out(id)?.into());
      }
    }
    Ok(count)
  }

  /// Stops when the time is over, but never before it read one block.
  pub fn calls(&self, search: &CallSearch, limit: usize, end: Instant) -> Result<FoundCalls> {
    let mut found = FoundCalls::default();
    for shelf in self.shelves.iter().rev() {
      shelf.add_calls(&mut found, search, limit, end)?;
      if found.calls.len() >= limit || found.stopped_before.is_some() {
        break;
      }
    }
    Ok(found)
  }

  pub fn count_calls(&self, ledger: u32) -> Result<CallCounts> {
    let mut counts = CallCounts::default();
    let (mut contracts, mut functions) = (HashSet::new(), HashSet::new());
    if let Some(segment) = self.segment_of(ledger) {
      for row in segment.rows_of(ledger)? {
        if let Some(contract) = row.called() {
          counts.calls = counts.calls.saturating_add(1);
          contracts.insert(contract);
          functions.insert(row.shape.function);
        }
      }
    }
    counts.contracts = contracts.len();
    counts.functions = functions.len();
    Ok(counts)
  }
}

/// Segments that share their dictionaries.
struct Shelf {
  names: Dictionaries,
  segments: Vec<Arc<SegmentReader>>,
}

impl Shelf {
  fn open(
    folder: &Path,
    manifest: &Manifest,
    segments: &[Segment],
    known: Option<&Index>,
  ) -> Result<Self> {
    let last = segments.last();
    let last = last.ok_or_else(|| Error::Unexpected("a shelf is empty".to_owned()))?;
    let names = manifest.names_folder(folder, &last.folder(folder));
    let open = |segment: &Segment| match known.and_then(|known| known.opened(segment)) {
      Some(opened) => Ok(opened),
      None => SegmentReader::open(folder, segment).map(Arc::new),
    };
    Ok(Self {
      names: Dictionaries::open(&names, last.pages())?,
      segments: segments.iter().map(open).collect::<Result<_>>()?,
    })
  }

  fn id(&self, subject: &Subject) -> Result<Option<u32>> {
    match subject {
      Subject::Account(address) => self.names.addresses.id(address),
      Subject::Contract(id) => self.names.addresses.id(&Address::Contract(*id)),
      Subject::Token(token) => self.names.tokens.id(token),
    }
  }

  fn add_to(
    &self,
    page: &mut Vec<Listed>,
    subject: &Subject,
    before: Position,
    limit: usize,
  ) -> Result<()> {
    let Some(id) = self.id(subject)? else {
      return Ok(());
    };
    for segment in self.segments.iter().rev() {
      let mut walk = segment.walk(subject, id, before)?;
      while page.len() < limit
        && let Some(rows) = walk.next_block()?
      {
        let wanted = limit.saturating_sub(page.len());
        for found in rows.iter().take(wanted) {
          page.push(self.listed(segment, subject, found)?);
        }
      }
    }
    Ok(())
  }

  fn first(&self, subject: &Subject) -> Result<Option<Listed>> {
    let Some(id) = self.id(subject)? else {
      return Ok(None);
    };
    let segments = self.segments.iter();
    for segment in segments.filter(|segment| id < segment.names(subject)) {
      if let Some(found) = segment.walk(subject, id, Position::END)?.first()? {
        return self.listed(segment, subject, &found).map(Some);
      }
    }
    Ok(None)
  }

  fn add_calls(
    &self,
    out: &mut FoundCalls,
    search: &CallSearch,
    limit: usize,
    end: Instant,
  ) -> Result<()> {
    let subject = Subject::Contract(search.contract);
    let Some(contract) = self.id(&subject)? else {
      return Ok(());
    };
    let function = search.function.clone().map(Function);
    let function = function.map(|name| self.names.functions.id(&name));
    let function = function.transpose()?;
    if function == Some(None) {
      return Ok(()); // nobody ever called one of this name
    }
    let segments = self.segments.iter().rev();
    for segment in segments.take_while(|segment| segment.last_ledger >= search.first_ledger) {
      let mut walk = segment.walk(&subject, contract, search.before)?;
      walk = walk.only_where_it_stands();
      let mut finder = segment.arguments.finder();
      while let Some(rows) = walk.next_block()? {
        for found in &rows {
          if found.row.position.ledger < search.first_ledger || out.calls.len() >= limit {
            return Ok(());
          }
          if function.is_none_or(|function| found.row.shape.function == function) {
            out
              .calls
              .push(self.call(segment, &mut finder, contract, found)?);
          }
        }
        if let Some(last) = rows.last()
          && Instant::now() >= end
        {
          out.stopped_before = Some(last.row.position);
          return Ok(());
        }
      }
    }
    Ok(())
  }

  fn call(
    &self,
    segment: &SegmentReader,
    finder: &mut CallFinder<'_>,
    contract: u32,
    found: &Found,
  ) -> Result<Call> {
    let position = found.row.position;
    let function = found.row.shape.function;
    let function = function.ok_or_else(|| ledger_error(position.ledger, "a call has no function"));
    Ok(Call {
      position,
      close_time: segment.close_time(position.ledger)?,
      function: self.function(function?)?,
      kept: self.kept(finder, contract, found)?,
    })
  }

  fn kept(
    &self,
    finder: &mut CallFinder<'_>,
    contract: u32,
    found: &Found,
  ) -> Result<Option<KeptCall>> {
    let row = u32::try_from(found.number).unwrap_or(u32::MAX);
    let Some(call) = finder.find(CallKey { contract, row })? else {
      return Ok(None);
    };
    Ok(Some(KeptCall {
      hash: call.hash,
      fee: call.fee,
      arguments: call.xdr(|id| self.names.addresses.get(id))?,
    }))
  }

  fn listed(&self, segment: &SegmentReader, subject: &Subject, found: &Found) -> Result<Listed> {
    let mut listed = Listed {
      position: found.row.position,
      row: self.row(&found.row)?,
      contract_use: None,
      call: None,
    };
    let Subject::Contract(contract) = subject else {
      return Ok(listed);
    };
    let (function, direct) = match found.note {
      Some(note) => (self.function(note >> 1)?, note & 1 == 1),
      None => (listed.row.function.clone().unwrap_or_default(), true),
    };
    listed.contract_use = Some(ContractUse {
      contract: *contract,
      function,
      direct,
    });
    // only of the contract that was called itself
    if let (Some(contract), None) = (found.row.called(), found.note) {
      listed.call = self.kept(&mut segment.arguments.finder(), contract, found)?;
    }
    Ok(listed)
  }

  fn row(&self, row: &StoredRow) -> Result<Row> {
    let shape = &row.shape;
    let kind = Kind::from_code(shape.kind);
    let other = match shape.other {
      Other::Nobody => None,
      Other::Source => Some(row.source),
      Other::Separate => row.other,
      Other::Contract(id) | Other::Pool(id) => Some(id),
    };
    let address = |id| self.names.addresses.get(id);
    Ok(Row {
      succeeded: shape.succeeded,
      kind: kind.ok_or_else(|| Error::Unexpected(format!("kind {} is not known", shape.kind)))?,
      operations: shape.operations,
      source: address(row.source)?,
      other: other.map(address).transpose()?,
      sent: self.side(shape.sent, row.sent)?,
      received: self.side(shape.received, row.received)?,
      function: shape.function.map(|id| self.function(id)).transpose()?,
    })
  }

  fn function(&self, id: u32) -> Result<Vec<u8>> {
    let Function(name) = self.names.functions.get(id)?;
    Ok(name)
  }

  fn side(&self, side: Option<ShapeSide>, known: i128) -> Result<Option<Side>> {
    let Some(side) = side else {
      return Ok(None);
    };
    Ok(Some(Side {
      token: self.names.tokens.get(side.token)?,
      amount: match side.amount {
        AmountForm::Known => Amount::Known(known),
        AmountForm::Unknown => Amount::Unknown,
        AmountForm::TooLarge => Amount::TooLarge,
      },
    }))
  }
}

struct SegmentReader {
  first_ledger: u32,
  last_ledger: u32,
  figures: FiguresReader,
  hashes: HashReader,
  rows: RowReader,
  accounts: ListReader,
  contracts: ListReader,
  tokens: ListReader,
  arguments: ArgumentReader,
}

impl SegmentReader {
  fn open(index: &Path, segment: &Segment) -> Result<Self> {
    let folder = segment.folder(index);
    let first = segment.first_ledger;
    let list = |part| ListReader::open(&folder, part, first);
    Ok(Self {
      first_ledger: first,
      last_ledger: segment.last_ledger,
      figures: FiguresReader::open(&folder, first)?,
      hashes: HashReader::open(&folder, first)?,
      rows: RowReader::open(&folder, first)?,
      accounts: list(Part::Accounts)?,
      contracts: list(Part::Contracts)?,
      tokens: list(Part::Tokens)?,
      arguments: ArgumentReader::open(&folder, first)?,
    })
  }

  fn walk(&self, subject: &Subject, id: u32, before: Position) -> Result<Walk<'_>> {
    let end = if before.ledger > self.last_ledger {
      self.rows.rows()
    } else {
      self.rows.rows_before(before)?
    };
    let walk = |list, stands_in| Walk::new(&self.rows, list, id, end, stands_in);
    Ok(match subject {
      Subject::Account(_) => walk(&self.accounts, |row, id| row.accounts().contains(&Some(id))),
      Subject::Contract(_) => walk(&self.contracts, |row, id| row.called() == Some(id)),
      Subject::Token(_) => walk(&self.tokens, |row, id| row.tokens().contains(&Some(id))),
    })
  }

  // Its rows and lists have only ids below this one. A name gets its id when
  // it first appears.
  fn names(&self, subject: &Subject) -> u32 {
    let bounds = self.rows.bounds();
    match subject {
      Subject::Account(_) | Subject::Contract(_) => bounds.addresses,
      Subject::Token(_) => bounds.tokens,
    }
  }

  fn ledgers(&self) -> RangeInclusive<u32> {
    self.first_ledger..=self.last_ledger
  }

  fn close_time(&self, ledger: u32) -> Result<u64> {
    let before = ledger.saturating_sub(self.first_ledger);
    Ok(self.figures.after(before)?.close_time)
  }

  fn rows_of(&self, ledger: u32) -> Result<Vec<StoredRow>> {
    let start = self.rows.rows_before(Position { ledger, place: 0 })?;
    let mut found = Vec::new();
    for block in start / ROWS_PER_BLOCK..self.rows.blocks() {
      let rows = self.rows.block(block)?;
      let goes_on = rows
        .last()
        .is_some_and(|last| last.position.ledger <= ledger);
      let rows = rows.into_iter();
      found.extend(rows.filter(|row| row.position.ledger == ledger));
      if !goes_on {
        break;
      }
    }
    Ok(found)
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
pub mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::groups::merge_all;
  use crate::history::ledger::LedgerFacts;
  use crate::history::model::{Listing, Transaction};
  use crate::history::sample::{
    addresses, ledgers, parts, reopened, some_ledgers, store, tokens, transaction_of, with_failures,
  };
  use proptest::prelude::*;
  use std::collections::HashMap;
  use std::time::Duration;

  const NEWEST: usize = 100;

  fn subjects() -> Vec<Subject> {
    let contract = |address: &Address| match address {
      Address::Contract(id) => Some(Subject::Contract(*id)),
      Address::Account(_) | Address::Pool(_) => None,
    };
    let contracts: Vec<_> = addresses().iter().filter_map(contract).collect();
    let accounts = addresses().into_iter().map(Subject::Account);
    let tokens = tokens().into_iter().map(Subject::Token);
    accounts.chain(contracts).chain(tokens).collect()
  }

  // lets an account take part in few transactions, sometimes as their source
  fn add_guest(
    ledgers: &mut [LedgerFacts],
    guest: Address,
    visits: &[(prop::sample::Index, bool)],
  ) {
    let transactions = ledgers
      .iter_mut()
      .flat_map(|ledger| &mut ledger.transactions);
    let mut transactions: Vec<&mut Transaction> = transactions.collect();
    if transactions.is_empty() {
      return;
    }
    for (place, is_source) in visits {
      let place = place.index(transactions.len());
      let transaction = &mut transactions[place];
      transaction.accounts.push(guest);
      transaction.accounts.sort_unstable();
      transaction.accounts.dedup();
      if *is_source {
        transaction.row.source = guest;
      }
    }
  }

  /// Every transaction that must have a row, the newest first.
  pub fn with_a_row<'a>(parts: &[&'a [LedgerFacts]]) -> Vec<(Position, &'a Transaction)> {
    let mut rows = Vec::new();
    for ledgers in parts.iter().rev() {
      let mut kept: HashMap<Address, usize> = HashMap::new();
      for ledger in ledgers.iter().rev() {
        for (place, transaction) in (0..)
          .zip(&ledger.transactions)
          .collect::<Vec<_>>()
          .into_iter()
          .rev()
        {
          if transaction.listing == Listing::NewestOnly {
            let kept = kept.entry(transaction.row.source).or_default();
            *kept += 1;
            if *kept > NEWEST {
              continue;
            }
          }
          let ledger = ledger.sequence;
          rows.push((Position { ledger, place }, transaction));
        }
      }
    }
    rows
  }

  // the simplest way to answer: look at every transaction
  fn wanted(subject: &Subject, position: Position, transaction: &Transaction) -> Option<Listed> {
    let row = &transaction.row;
    let mut listed = Listed {
      position,
      row: row.clone(),
      contract_use: None,
      call: None,
    };
    let belongs = match subject {
      Subject::Account(address) => transaction.accounts.contains(address),
      Subject::Token(token) => {
        let sides = [row.sent, row.received];
        sides.iter().flatten().any(|side| side.token == *token)
      }
      Subject::Contract(id) => {
        let mut uses = transaction.contracts.iter();
        listed.contract_use = uses.find(|used| used.contract == *id).cloned();
        let called = row.kind == Kind::ContractCall && row.other == Some(Address::Contract(*id));
        let arguments = transaction.arguments.clone().filter(|_| called);
        listed.call = arguments.map(|arguments| KeptCall {
          hash: transaction.hash,
          fee: transaction.fee,
          arguments,
        });
        listed.contract_use.is_some()
      }
    };
    belongs.then_some(listed)
  }

  fn walk(index: &Index, subject: &Subject, end: Position, limit: usize) -> Vec<Listed> {
    let mut found: Vec<Listed> = Vec::new();
    loop {
      let before = found.last().map_or(end, |last| last.position);
      let page = index.page(subject, before, limit).unwrap();
      assert!(page.len() <= limit);
      let is_last = page.len() < limit;
      found.extend(page);
      if is_last {
        return found;
      }
    }
  }

  // the simplest way to find calls
  fn wanted_calls(
    ledgers: &[LedgerFacts],
    rows: &[(Position, &Transaction)],
    search: &CallSearch,
  ) -> Vec<Call> {
    let times: HashMap<u32, u64> = ledgers
      .iter()
      .map(|ledger| (ledger.sequence, ledger.close_time))
      .collect();
    let mut calls = Vec::new();
    for (position, transaction) in rows {
      let row = &transaction.row;
      let is_call = row.kind == Kind::ContractCall
        && row.other == Some(Address::Contract(search.contract))
        && (search.function.is_none() || row.function == search.function);
      if is_call && *position < search.before && position.ledger >= search.first_ledger {
        calls.push(Call {
          position: *position,
          close_time: times[&position.ledger],
          function: row.function.clone().unwrap(),
          kept: Some(KeptCall {
            hash: transaction.hash,
            fee: transaction.fee,
            arguments: transaction.arguments.clone().unwrap(),
          }),
        });
      }
    }
    calls
  }

  // every step gives a call or gets further back
  fn walk_calls(index: &Index, search: &CallSearch, limit: usize, end: Instant) -> Vec<Call> {
    let mut found: Vec<Call> = Vec::new();
    let mut search = search.clone();
    loop {
      let page = index.calls(&search, limit, end).unwrap();
      assert!(page.calls.len() <= limit);
      let last = page.calls.last().map(|call| call.position);
      let is_full = page.calls.len() == limit;
      found.extend(page.calls);
      let Some(next) = page.stopped_before.or(last.filter(|_| is_full)) else {
        return found;
      };
      assert!(next < search.before);
      search.before = next;
    }
  }

  fn search() -> impl Strategy<Value = (CallSearch, [prop::sample::Index; 2])> {
    let functions = [
      b"".to_vec(),
      b"swap".to_vec(),
      vec![255; 32],
      b"never".to_vec(),
    ];
    let function = prop::option::of(prop::sample::select(functions.to_vec()));
    let ends = any::<[prop::sample::Index; 2]>();
    (0..11u8, function, ends).prop_map(|(contract, function, ends)| {
      let search = CallSearch {
        contract: [contract; 32],
        function,
        first_ledger: 0,
        before: Position::END,
      };
      (search, ends)
    })
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(16))]
    #[test]
    fn a_search_gives_every_call_once_in_order(
      ledgers in ledgers().prop_map(with_failures),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..5),
      separate in any::<bool>(),
      searches in prop::collection::vec(search(), 30),
      limit in 1usize..60,
      in_a_hurry in any::<bool>(),
    ) {
      let parts = parts(&ledgers, &cuts);
      let folder = Folder::create();
      store(folder.path(), &parts, separate);
      if !separate {
        merge_all(reopened(folder.path()), 700).unwrap();
      }
      let index = Index::open(folder.path()).unwrap();
      let now = Instant::now();
      let end = if in_a_hurry { now } else { now + Duration::from_secs(600) };
      let rows = with_a_row(&parts);
      for (mut search, [first, before]) in searches {
        let wanted = wanted_calls(&ledgers, &rows, &search);
        prop_assert_eq!(walk_calls(&index, &search, limit, end), wanted);
        search.first_ledger = ledgers[first.index(ledgers.len())].sequence;
        search.before = rows[before.index(rows.len())].0;
        let wanted = wanted_calls(&ledgers, &rows, &search);
        prop_assert_eq!(walk_calls(&index, &search, limit, end), wanted);
      }
    }

    #[test]
    fn the_first_row_is_found_in_whichever_segment_it_lies(
      mut ledgers in ledgers(),
      guests in prop::collection::vec(
        prop::collection::vec((any::<prop::sample::Index>(), any::<bool>()), 0..4),
        9,
      ),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..5),
      separate in any::<bool>(),
      transactions_per_group in 1u64..1000,
    ) {
      let names = (100..).map(|number| Address::Account([number; 32]));
      let guests: Vec<_> = names.zip(guests).collect();
      for (guest, visits) in &guests {
        add_guest(&mut ledgers, *guest, visits);
      }
      let parts = parts(&ledgers, &cuts);
      let folder = Folder::create();
      store(folder.path(), &parts, separate);
      if !separate {
        merge_all(reopened(folder.path()), transactions_per_group).unwrap();
      }
      let index = Index::open(folder.path()).unwrap();
      let rows = with_a_row(&parts);
      for (guest, _) in guests {
        let subject = Subject::Account(guest);
        let mut oldest = rows.iter().rev();
        let first = oldest.find_map(|(place, row)| wanted(&subject, *place, row));
        prop_assert_eq!(index.first(&subject).unwrap(), first);
      }
    }

    // a page has room for 124 addresses, and the last page of a segment counts as full
    #[test]
    fn the_first_row_is_found_where_the_names_of_a_segment_end(
      accounts in prop::collection::vec(prop_oneof![Just(124), 1usize..260], 1..5),
      merge in any::<bool>(),
    ) {
      let mut ledgers = some_ledgers();
      ledgers.truncate(accounts.len());
      for ((part, ledger), accounts) in (0u8..).zip(&mut ledgers).zip(accounts) {
        let own = (0u32..).take(accounts).map(|number| {
          let mut id = [part; 32];
          id[..4].copy_from_slice(&number.to_be_bytes());
          transaction_of(Address::Account(id), Listing::Always)
        });
        ledger.transactions = own.collect();
      }
      let parts: Vec<_> = ledgers.chunks(1).collect();
      let folder = Folder::create();
      store(folder.path(), &parts, false);
      if merge {
        merge_all(reopened(folder.path()), 200).unwrap();
      }
      let index = Index::open(folder.path()).unwrap();
      for (place, row) in with_a_row(&parts) {
        let subject = Subject::Account(row.row.source);
        prop_assert_eq!(index.first(&subject).unwrap(), wanted(&subject, place, row));
      }
    }

    #[test]
    fn numbers_and_times_are_those_of_the_ledgers(
      ledgers in ledgers().prop_map(with_failures),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..5),
    ) {
      let parts = parts(&ledgers, &cuts);
      let folder = Folder::create();
      store(folder.path(), &parts, false);
      merge_all(reopened(folder.path()), 700).unwrap();
      let index = Index::open(folder.path()).unwrap();
      let [first, last] = [&ledgers[0], &ledgers[ledgers.len() - 1]];
      prop_assert_eq!([index.first_ledger(), index.last_ledger()], [first.sequence, last.sequence]);
      prop_assert_eq!(index.last_close_time(), last.close_time);
      for ledger in &ledgers {
        prop_assert_eq!(index.close_time(ledger.sequence).unwrap(), ledger.close_time);
        let calls: Vec<_> = ledger.transactions.iter().filter_map(Transaction::called).collect();
        let contracts: HashSet<_> = calls.iter().map(|(contract, _)| contract).collect();
        let functions: HashSet<_> = calls.iter().map(|(_, function)| function).collect();
        let counts = CallCounts {
          calls: calls.len(),
          contracts: contracts.len(),
          functions: functions.len(),
        };
        prop_assert_eq!(index.count_calls(ledger.sequence).unwrap(), counts);
        for time in [ledger.close_time - 1, ledger.close_time, ledger.close_time + 1] {
          let since = ledgers.iter().find(|ledger| ledger.close_time >= time);
          let since = since.map_or(last.sequence + 1, |ledger| ledger.sequence);
          prop_assert_eq!(index.first_since(time).unwrap(), since);
        }
      }
      for outside in [first.sequence - 1, last.sequence + 1] {
        prop_assert!(index.close_time(outside).is_err());
        prop_assert_eq!(index.count_calls(outside).unwrap(), CallCounts::default());
      }

      let rows = with_a_row(&parts);
      for address in addresses() {
        let own = |transaction: &&Transaction| {
          transaction.row.source == address && transaction.listing == Listing::NewestOnly
        };
        let all = ledgers.iter().flat_map(|ledger| &ledger.transactions);
        let with_a_row = rows.iter().map(|(_, transaction)| *transaction);
        let left_out = all.filter(own).count() - with_a_row.filter(own).count();
        prop_assert_eq!(index.left_out(&address).unwrap(), u64::try_from(left_out).unwrap());
      }
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(8))]
    #[test]
    fn the_pages_of_a_history_give_every_row_once_in_order(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..5),
      separate in any::<bool>(),
      transactions_per_group in 100u64..2000,
      limit in 5usize..60,
      from in any::<prop::sample::Index>(),
    ) {
      let parts = parts(&ledgers, &cuts);
      let folder = Folder::create();
      store(folder.path(), &parts, separate);
      if !separate {
        merge_all(reopened(folder.path()), transactions_per_group).unwrap();
      }
      let index = Index::open(folder.path()).unwrap();

      let rows = with_a_row(&parts);
      let end = Position { ledger: u32::MAX, place: 0 };
      let middle = rows.get(from.index(rows.len() + 1)).map_or(end, |(position, _)| *position);
      for subject in subjects() {
        let rows = rows.iter().filter_map(|(place, row)| wanted(&subject, *place, row));
        let rows: Vec<Listed> = rows.collect();
        prop_assert_eq!(&walk(&index, &subject, end, limit), &rows);
        prop_assert_eq!(index.first(&subject).unwrap(), rows.last().cloned());
        let page = rows.iter().filter(|listed| listed.position < middle).take(limit);
        let page: Vec<Listed> = page.cloned().collect();
        prop_assert_eq!(index.page(&subject, middle, limit).unwrap(), page);
      }
      for ledger in &ledgers {
        for transaction in &ledger.transactions {
          for hash in [Some(transaction.hash), transaction.inner_hash].iter().flatten() {
            prop_assert!(index.ledgers(hash).unwrap().contains(&ledger.sequence));
          }
        }
      }
    }

    // the first index goes on answering although its files are gone
    #[test]
    fn a_merge_changes_no_answer(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 1..9),
      transactions_per_group in 1u64..1000,
      limit in 1usize..60,
      from in any::<prop::sample::Index>(),
      absent in any::<[u8; 32]>(),
    ) {
      let folder = Folder::create();
      store(folder.path(), &parts(&ledgers, &cuts), false);
      let before = Index::open(folder.path()).unwrap();
      merge_all(reopened(folder.path()), transactions_per_group).unwrap();
      let after = Index::open(folder.path()).unwrap();
      let end = Position { ledger: u32::MAX, place: 0 };
      let middle = Position { ledger: from.get(&ledgers).sequence, place: 40 };
      for subject in subjects() {
        for start in [middle, end] {
          let wanted = before.page(&subject, start, limit).unwrap();
          prop_assert_eq!(after.page(&subject, start, limit).unwrap(), wanted);
        }
        prop_assert_eq!(after.first(&subject).unwrap(), before.first(&subject).unwrap());
      }
      let transactions = ledgers.iter().flat_map(|ledger| &ledger.transactions);
      let hashes = transactions.flat_map(|transaction| [Some(transaction.hash), transaction.inner_hash]);
      for hash in hashes.flatten().step_by(9).chain([absent]) {
        prop_assert_eq!(after.ledgers(&hash).unwrap(), before.ledgers(&hash).unwrap());
      }
    }
  }

  #[test]
  fn a_search_stops_after_a_block_when_the_time_is_over() {
    let folder = Folder::create();
    store(folder.path(), &[&some_ledgers()], false);
    let index = Index::open(folder.path()).unwrap();
    let search = CallSearch {
      contract: [0; 32],
      function: None,
      first_ledger: 0,
      before: Position::END,
    };
    let now = Instant::now();
    let all = index.calls(&search, usize::MAX, now + Duration::from_secs(600));
    let all = all.unwrap().calls;
    let found = index.calls(&search, usize::MAX, now).unwrap();
    let last = found.calls.last().map(|call| call.position);
    assert!(last.is_some());
    assert_eq!(found.stopped_before, last);
    assert_eq!(found.calls, all[..found.calls.len()]);
    assert!(found.calls.len() < all.len() / 2);
  }

  #[test]
  fn an_index_opens_while_a_merge_deletes_its_files() {
    let ledgers = some_ledgers();
    let (first, second) = ledgers.split_at(ledgers.len() / 2);
    let folder = Folder::create();
    store(folder.path(), &[first, second], false);
    let old = Manifest::existing(folder.path()).unwrap();
    merge_all(reopened(folder.path()), 1200).unwrap();
    assert!(Index::of(&old, folder.path(), None).is_err());
    let index = Index::open_as(old, folder.path(), None).unwrap();
    let hash = second[0].transactions[0].hash;
    assert_eq!(index.ledgers(&hash).unwrap(), [second[0].sequence]);

    // without a newer manifest it is an error
    let now = Manifest::existing(folder.path()).unwrap();
    std::fs::remove_file(now.segments[0].folder(folder.path()).join("rows")).unwrap();
    assert!(Index::open_as(now, folder.path(), None).is_err());
  }
}
