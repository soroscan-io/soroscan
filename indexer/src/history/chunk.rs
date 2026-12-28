use std::collections::{BTreeMap, VecDeque};
use std::hash::Hash;

use foldhash::HashMap;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result, ledger_error};
use crate::history::arguments::{self, CallKey, StoredCall};
use crate::history::days::{DaySums, FlowDay, PairDay, TokenDay};
use crate::history::dictionary::{Dictionaries, Dictionary, Function, Record};
use crate::history::dump::day_of;
use crate::history::facts::{Digest, Fact, mark};
use crate::history::figures::Figures;
use crate::history::flows::{Flow, FlowDays, Numbers};
use crate::history::hashes::HashEntry;
use crate::history::ledger::LedgerFacts;
use crate::history::lives::StoredLives;
use crate::history::model::{Address, Amount, Kind, Listing, Row, Side, Token, Transaction};
use crate::history::packed::{Packer, Unpacker};
use crate::history::rows::{AmountForm, Bounds, Other, Position, Shape, ShapeSide, StoredRow};
use crate::history::sums::{PairSums, Sums};

/// Of the transactions that failed or only placed idle offers, this many per
/// source account and chunk have a row.
pub const NEWEST_PER_ACCOUNT: usize = 100;
/// Hash, fee and arguments are kept of this many calls per contract and chunk.
pub const NEWEST_CALLS: usize = 20_000;

/// Numbers for the names of one chunk, in the order they come up.
struct Interner<T> {
  ids: HashMap<T, u32>,
  names: Vec<T>,
}

impl<T: Clone + Eq + Hash> Interner<T> {
  fn new() -> Self {
    Self {
      ids: HashMap::default(),
      names: Vec::new(),
    }
  }

  fn id(&mut self, name: &T) -> u32 {
    if let Some(id) = self.ids.get(name) {
      return *id;
    }
    let id = u32::try_from(self.names.len()).unwrap_or(u32::MAX);
    self.ids.insert(name.clone(), id);
    self.names.push(name.clone());
    id
  }
}

/// A transaction as rows and lists keep it, with numbers in place of names.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Item {
  pub row: StoredRow,
  /// Everybody who took part, apart from the source.
  pub accounts: Vec<u32>,
  pub contracts: Vec<StoredUse>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StoredUse {
  pub contract: u32,
  pub function: u32,
  pub direct: bool,
}

impl StoredUse {
  /// Whether the row alone tells of this use: it names the called contract
  /// and the function.
  pub fn stands_in(&self, row: &StoredRow) -> bool {
    self.direct && row.called() == Some(self.contract) && row.shape.function == Some(self.function)
  }
}

const SUCCEEDED: u8 = 32;
const ALWAYS: u8 = 64;

impl Item {
  fn pack(&self, out: &mut Packer) {
    let shape = &self.row.shape;
    let succeeded = if shape.succeeded { SUCCEEDED } else { 0 };
    let always = if shape.always { ALWAYS } else { 0 };
    out.0.push(shape.kind | succeeded | always);
    out.number(self.row.position.place);
    out.number(shape.operations);
    out.number(self.row.source);
    match shape.other {
      Other::Nobody => out.number(0u8),
      Other::Source => out.number(1u8),
      Other::Separate => {
        out.number(2u8);
        out.number(self.row.other.unwrap_or(0));
      }
      Other::Contract(id) => out.number(u64::from(id).saturating_mul(2).saturating_add(3)),
      Other::Pool(id) => out.number(u64::from(id).saturating_mul(2).saturating_add(4)),
    }
    pack_side(out, shape.sent, self.row.sent);
    pack_side(out, shape.received, self.row.received);
    let function = shape.function.map(|id| u64::from(id).saturating_add(1));
    out.number(function.unwrap_or(0));
    out.number(u64::try_from(self.accounts.len()).unwrap_or(0));
    for account in &self.accounts {
      out.number(*account);
    }
    out.number(u64::try_from(self.contracts.len()).unwrap_or(0));
    for used in &self.contracts {
      out.number(used.contract);
      out.number((u64::from(used.function) << 1) | u64::from(used.direct));
    }
  }

  fn unpack(ledger: u32, bytes: &mut Unpacker<'_>) -> Option<Self> {
    let flags: u8 = bytes.number()?;
    let place = bytes.number()?;
    let operations = bytes.number()?;
    let source = bytes.number()?;
    let mut separate = None;
    let other = match bytes.number::<u64>()? {
      0 => Other::Nobody,
      1 => Other::Source,
      2 => {
        separate = Some(bytes.number()?);
        Other::Separate
      }
      form if form & 1 == 1 => Other::Contract(u32::try_from(form >> 1).ok()?.checked_sub(1)?),
      form => Other::Pool(u32::try_from(form >> 1).ok()?.checked_sub(2)?),
    };
    let (sent_side, sent) = unpack_side(bytes)?;
    let (received_side, received) = unpack_side(bytes)?;
    let function = bytes.number::<u64>()?.checked_sub(1);
    let row = StoredRow {
      position: Position { ledger, place },
      shape: Shape {
        kind: flags & 31,
        succeeded: flags & SUCCEEDED != 0,
        always: flags & ALWAYS != 0,
        operations,
        other,
        sent: sent_side,
        received: received_side,
        function: function.map(u32::try_from).transpose().ok()?,
      },
      source,
      other: separate,
      sent,
      received,
    };
    let count = bytes.number()?;
    let accounts = (0..count)
      .map(|_: usize| bytes.number())
      .collect::<Option<_>>()?;
    let count = bytes.number()?;
    let contracts = (0..count).map(|_: usize| {
      let contract = bytes.number()?;
      let rest: u64 = bytes.number()?;
      Some(StoredUse {
        contract,
        function: u32::try_from(rest >> 1).ok()?,
        direct: rest & 1 == 1,
      })
    });
    let contracts = contracts.collect::<Option<_>>()?;
    Some(Self {
      row,
      accounts,
      contracts,
    })
  }
}

fn pack_side(out: &mut Packer, side: Option<ShapeSide>, amount: i128) {
  let Some(side) = side else {
    out.number(0u8);
    return;
  };
  let form = match side.amount {
    AmountForm::Known => 1,
    AmountForm::Unknown => 2,
    AmountForm::TooLarge => 3,
  };
  out.number((u64::from(side.token) << 2) | form);
  if side.amount == AmountForm::Known {
    out.signed(amount);
  }
}

fn unpack_side(bytes: &mut Unpacker<'_>) -> Option<(Option<ShapeSide>, i128)> {
  let side: u64 = bytes.number()?;
  let amount = match side & 3 {
    0 => return Some((None, 0)),
    1 => AmountForm::Known,
    2 => AmountForm::Unknown,
    _ => AmountForm::TooLarge,
  };
  let token = u32::try_from(side >> 2).ok()?;
  let known = if amount == AmountForm::Known {
    bytes.signed()?
  } else {
    0
  };
  Some((Some(ShapeSide { token, amount }), known))
}

struct Call {
  position: Position,
  said: Digest,
  hash: [u8; 32],
  fee: i64,
  xdr: Vec<u8>,
}

/// An item that stays only as long as it is one of the newest of its source.
struct Waiting {
  position: Position,
  said: Digest,
  packed: Box<[u8]>,
}

#[derive(Default)]
struct Newest {
  // also those that are not kept
  transactions: u32,
  kept: VecDeque<Waiting>,
}

impl Newest {
  fn left_out(&self) -> u32 {
    let kept = u32::try_from(self.kept.len()).unwrap_or(u32::MAX);
    self.transactions.saturating_sub(kept)
  }
}

/// Ledgers in a row, packed in memory until all of them are there. Which
/// transactions of an account are its newest ones shows only at the end.
pub struct Chunk {
  first_ledger: u32,
  // items that stay in any case, one after the other
  ledgers: Vec<Vec<u8>>,
  digests: Vec<Digest>,
  figures: Vec<Figures>,
  hashes: Vec<HashEntry>,
  addresses: Interner<Address>,
  tokens: Interner<Token>,
  functions: Interner<Function>,
  // per source
  newest: HashMap<u32, Newest>,
  // newest calls per contract
  calls: HashMap<u32, VecDeque<Call>>,
  lives: Vec<StoredLives>,
  days: BTreeMap<u32, Sums>,
  flows: FlowDays,
  differences: usize,
}

impl Chunk {
  pub fn new(first_ledger: u32) -> Self {
    Self {
      first_ledger,
      ledgers: Vec::new(),
      digests: Vec::new(),
      figures: Vec::new(),
      hashes: Vec::new(),
      addresses: Interner::new(),
      tokens: Interner::new(),
      functions: Interner::new(),
      newest: HashMap::default(),
      calls: HashMap::default(),
      lives: Vec::new(),
      days: BTreeMap::new(),
      flows: FlowDays::default(),
      differences: 0,
    }
  }

  pub fn add(&mut self, ledger: &LedgerFacts) -> Result<()> {
    let sequence = ledger.sequence;
    let offset = u32::try_from(self.ledgers.len()).unwrap_or(u32::MAX);
    if self.first_ledger.checked_add(offset) != Some(sequence) {
      return Err(ledger_error(sequence, "is not the next one of the chunk"));
    }
    let fees = ledger.sums.network.fees.fitting();
    let fees = fees.and_then(|fees| i64::try_from(fees).ok());
    let mut figures = Figures {
      close_time: ledger.close_time,
      fees: fees.ok_or_else(|| ledger_error(sequence, "has fees beyond all coins"))?,
      ..Figures::default()
    };
    let mut packed = Packer::default();
    let mut digest = Digest::default();
    for (place, transaction) in (0..).zip(&ledger.transactions) {
      let position = Position {
        ledger: sequence,
        place,
      };
      count(&mut figures, transaction);
      self.add_hashes(offset, transaction);
      let item = self.item(position, transaction);
      let said = Digest::of(position, transaction);
      match transaction.listing {
        Listing::Always => {
          item.pack(&mut packed);
          digest.merge(said);
        }
        Listing::NewestOnly => self.keep_as_newest(&item, said),
      }
      self.keep_call(&item, transaction);
      digest.merge(Digest::of_lives(position, transaction));
      self.lives.extend(StoredLives::of(position, transaction));
    }
    self.ledgers.push(exact(packed));
    self.digests.push(digest);
    self.figures.push(figures);
    self.add_to_day(day_of(ledger.close_time), ledger);
    Ok(())
  }

  fn add_to_day(&mut self, day: u32, ledger: &LedgerFacts) {
    self.days.entry(day).or_default().merge(&ledger.sums);
    let flows = self.flows.day(day);
    for ((address, token), flow) in &ledger.flows {
      let numbers = (self.addresses.id(address), self.tokens.id(token));
      flows.entry(numbers).or_default().merge(flow);
    }
    self.differences = self.differences.saturating_add(ledger.differences.len());
  }

  fn add_hashes(&mut self, offset: u32, transaction: &Transaction) {
    let hashes = [Some(transaction.hash), transaction.inner_hash];
    let entries = hashes.iter().flatten();
    self
      .hashes
      .extend(entries.map(|hash| HashEntry::new(hash, offset)));
  }

  fn keep_as_newest(&mut self, item: &Item, said: Digest) {
    let mut packed = Packer::default();
    item.pack(&mut packed);
    let newest = self.newest.entry(item.row.source).or_default();
    newest.transactions = newest.transactions.saturating_add(1);
    if newest.kept.len() >= NEWEST_PER_ACCOUNT {
      newest.kept.pop_front();
    }
    newest.kept.push_back(Waiting {
      position: item.row.position,
      said,
      packed: packed.0.into_boxed_slice(),
    });
  }

  fn keep_call(&mut self, item: &Item, transaction: &Transaction) {
    let (Some(contract), Some(xdr)) = (item.row.called(), &transaction.arguments) else {
      return;
    };
    let calls = self.calls.entry(contract).or_default();
    if calls.len() >= NEWEST_CALLS {
      calls.pop_front();
    }
    calls.push_back(Call {
      position: item.row.position,
      said: Digest::of_call(item.row.position, transaction),
      hash: transaction.hash,
      fee: transaction.fee,
      xdr: xdr.clone(),
    });
  }

  fn item(&mut self, position: Position, transaction: &Transaction) -> Item {
    let row = self.row(position, transaction);
    let accounts = transaction
      .accounts
      .iter()
      .filter(|account| **account != transaction.row.source);
    let accounts = accounts.map(|account| self.addresses.id(account)).collect();
    let mut contracts = Vec::with_capacity(transaction.contracts.len());
    for used in &transaction.contracts {
      contracts.push(StoredUse {
        contract: self.addresses.id(&Address::Contract(used.contract)),
        function: self.functions.id(&Function(used.function.clone())),
        direct: used.direct,
      });
    }
    Item {
      row,
      accounts,
      contracts,
    }
  }

  fn row(&mut self, position: Position, transaction: &Transaction) -> StoredRow {
    let row = &transaction.row;
    let source = self.addresses.id(&row.source);
    let (other, separate) = self.other(row);
    let function = row.function.as_ref();
    StoredRow {
      position,
      shape: Shape {
        kind: row.kind.code(),
        succeeded: row.succeeded,
        always: transaction.listing == Listing::Always,
        operations: row.operations,
        other,
        sent: self.side(row.sent),
        received: self.side(row.received),
        function: function.map(|name| self.functions.id(&Function(name.clone()))),
      },
      source,
      other: separate,
      sent: known_amount(row.sent),
      received: known_amount(row.received),
    }
  }

  fn other(&mut self, row: &Row) -> (Other, Option<u32>) {
    let Some(other) = row.other else {
      return (Other::Nobody, None);
    };
    if other == row.source {
      return (Other::Source, None);
    }
    let id = self.addresses.id(&other);
    match other {
      Address::Pool(_) => (Other::Pool(id), None),
      Address::Contract(_) if row.kind == Kind::ContractCall => (Other::Contract(id), None),
      Address::Contract(_) | Address::Account(_) => (Other::Separate, Some(id)),
    }
  }

  fn side(&mut self, side: Option<Side>) -> Option<ShapeSide> {
    let side = side?;
    Some(ShapeSide {
      token: self.tokens.id(&side.token),
      amount: match side.amount {
        Amount::Known(_) => AmountForm::Known,
        Amount::Unknown => AmountForm::Unknown,
        Amount::TooLarge => AmountForm::TooLarge,
      },
    })
  }

  /// Puts all rows in order and gives every name its id. Also returns what
  /// the ledgers said, for the comparison with the finished files.
  pub fn finish(mut self, names: &mut Dictionaries) -> Result<(Finished, Digests)> {
    let mut finisher = Finisher {
      ids: Ids {
        addresses: Renaming::new(self.addresses, &mut names.addresses),
        tokens: Renaming::new(self.tokens, &mut names.tokens),
        functions: Renaming::new(self.functions, &mut names.functions),
      },
      waiting_calls: self.calls,
      calls: Vec::new(),
      counts: Counts::default(),
    };
    add(&mut finisher.counts.differences, self.differences);
    let lines = self.lives.iter().map(|lives| lives.events.len());
    add(&mut finisher.counts.lives, lines.sum());
    let mut digests = Digests {
      ledgers: self.digests,
      whole: Digest::default(),
    };
    let mut left_out = Vec::new();
    let mut newest = Vec::new();
    for (source, own) in self.newest {
      finisher.counts.add_newest(own.transactions);
      left_out.push((source, own.left_out()));
      newest.extend(own.kept);
    }
    newest.sort_unstable_by_key(|waiting| waiting.position);
    let mut newest = newest.into_iter().peekable();

    let mut ledgers = Vec::with_capacity(self.ledgers.len());
    let said = digests.ledgers.iter_mut().zip(&mut self.figures);
    for ((sequence, packed), (digest, figures)) in (self.first_ledger..).zip(self.ledgers).zip(said)
    {
      let mut items = unpack_items(sequence, &packed)?;
      while let Some(waiting) = newest.next_if(|waiting| waiting.position.ledger == sequence) {
        items.extend(unpack_items(sequence, &waiting.packed)?);
        digest.merge(waiting.said);
      }
      items.sort_unstable_by_key(|item| item.row.position);
      figures.rows = u32::try_from(items.len()).unwrap_or(u32::MAX);
      finisher.counts.add_ledger(figures);
      ledgers.push(finisher.ledger(&mut items, digest)?);
    }
    let left_out = finisher.left_out(left_out, &mut digests.whole)?;
    let flows = self.flows.into_days();
    let bounds = finisher.ids.add_names_of_sums(&self.days, &flows)?;
    let days = finisher.days(self.days, flows, &mut digests.whole)?;
    let (calls, counts) = finisher.finish()?;
    self.hashes.sort_unstable();
    let finished = Finished {
      first_ledger: self.first_ledger,
      ledgers,
      bounds,
      figures: self.figures,
      hashes: self.hashes,
      left_out,
      calls,
      lives: self.lives,
      days,
      counts,
    };
    Ok((finished, digests))
  }
}

fn unpack_items(ledger: u32, packed: &[u8]) -> Result<Vec<Item>> {
  let mut bytes = Unpacker(packed);
  let mut items = Vec::new();
  while !bytes.0.is_empty() {
    let item = Item::unpack(ledger, &mut bytes);
    items.push(item.ok_or_else(|| ledger_error(ledger, "was packed in a wrong way"))?);
  }
  Ok(items)
}

// packed bytes stay for long, so they take no more room than they need
fn exact(packed: Packer) -> Vec<u8> {
  packed.0.into_boxed_slice().into_vec()
}

/// What goes into the files of a segment.
pub struct Finished {
  pub first_ledger: u32,
  ledgers: Vec<Vec<u8>>,
  /// The ids that stand in rows are below these.
  pub bounds: Bounds,
  pub figures: Vec<Figures>,
  /// Sorted.
  pub hashes: Vec<HashEntry>,
  /// Accounts and their number of transactions without a row, sorted.
  pub left_out: Vec<(u32, u32)>,
  /// Sorted.
  pub calls: Vec<(CallKey, StoredCall)>,
  /// Sorted.
  pub lives: Vec<StoredLives>,
  pub days: DaySums,
  pub counts: Counts,
}

impl Finished {
  /// The transactions that have a row, in order.
  pub fn items(&self) -> impl Iterator<Item = Item> {
    let ledgers = (self.first_ledger..).zip(&self.ledgers);
    ledgers.flat_map(|(sequence, packed)| {
      let mut bytes = Unpacker(packed);
      std::iter::from_fn(move || {
        if bytes.0.is_empty() {
          return None;
        }
        Item::unpack(sequence, &mut bytes)
      })
    })
  }
}

/// Digests of the facts of a segment: those of each ledger, and those that
/// belong to no single ledger.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Digests {
  pub ledgers: Vec<Digest>,
  pub whole: Digest,
}

/// How much a segment holds.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counts {
  pub ledgers: u64,
  pub transactions: u64,
  pub failed: u64,
  pub fee_bumps: u64,
  pub hashes: u64,
  pub rows: u64,
  pub account_entries: u64,
  pub contract_entries: u64,
  pub token_entries: u64,
  pub calls_with_arguments: u64,
  pub addresses: u64,
  pub tokens: u64,
  pub functions: u64,
  /// Transactions that failed or only placed idle offers, and how many of
  /// them the newest 20, 100 and 500 per account are.
  pub newest_only: u64,
  pub newest_20: u64,
  pub newest_100: u64,
  pub newest_500: u64,
  /// Balances that changed by another amount than the events of a ledger tell.
  pub differences: u64,
  /// Lines about contracts and codes. A segment from before there were any
  /// says nothing of them.
  #[serde(default, skip_serializing_if = "is_zero")]
  pub lives: u64,
}

fn is_zero(count: &u64) -> bool {
  *count == 0
}

impl Counts {
  /// Adds what another segment holds. How many names both use together is not
  /// known from their counts.
  pub fn add(&mut self, other: &Self) {
    let mut other = other.clone();
    for (own, more) in self.summed().into_iter().zip(other.summed()) {
      *own = own.saturating_add(*more);
    }
  }

  fn summed(&mut self) -> [&mut u64; 16] {
    let Self {
      ledgers,
      transactions,
      failed,
      fee_bumps,
      hashes,
      rows,
      account_entries,
      contract_entries,
      token_entries,
      calls_with_arguments,
      addresses: _,
      tokens: _,
      functions: _,
      newest_only,
      newest_20,
      newest_100,
      newest_500,
      differences,
      lives,
    } = self;
    [
      ledgers,
      transactions,
      failed,
      fee_bumps,
      hashes,
      rows,
      account_entries,
      contract_entries,
      token_entries,
      calls_with_arguments,
      newest_only,
      newest_20,
      newest_100,
      newest_500,
      differences,
      lives,
    ]
  }

  fn add_item(&mut self, item: &Item) {
    let tokens = item.row.tokens();
    add(&mut self.rows, 1);
    add(&mut self.account_entries, item.accounts.len());
    // the source, which is not among them
    add(&mut self.account_entries, 1);
    add(&mut self.contract_entries, item.contracts.len());
    add(&mut self.token_entries, tokens.iter().flatten().count());
  }

  fn add_ledger(&mut self, figures: &Figures) {
    let transactions = u64::from(figures.successful).saturating_add(figures.failed.into());
    let bumps = u64::from(figures.fee_bumps);
    let hashes = transactions.saturating_add(bumps);
    self.ledgers = self.ledgers.saturating_add(1);
    self.transactions = self.transactions.saturating_add(transactions);
    self.failed = self.failed.saturating_add(figures.failed.into());
    self.fee_bumps = self.fee_bumps.saturating_add(bumps);
    self.hashes = self.hashes.saturating_add(hashes);
  }

  fn add_newest(&mut self, transactions: u32) {
    let kept_by = |limit: u32| u64::from(transactions.min(limit));
    self.newest_only = self.newest_only.saturating_add(transactions.into());
    self.newest_20 = self.newest_20.saturating_add(kept_by(20));
    self.newest_100 = self.newest_100.saturating_add(kept_by(100));
    self.newest_500 = self.newest_500.saturating_add(kept_by(500));
  }
}

fn add(count: &mut u64, more: usize) {
  *count = count.saturating_add(u64::try_from(more).unwrap_or(u64::MAX));
}

fn known_amount(side: Option<Side>) -> i128 {
  match side.map(|side| side.amount) {
    Some(Amount::Known(amount)) => amount,
    Some(Amount::Unknown | Amount::TooLarge) | None => 0,
  }
}

fn count(figures: &mut Figures, transaction: &Transaction) {
  let [successful, failed] = &mut figures.operations;
  let (transactions, operations) = if transaction.row.succeeded {
    (&mut figures.successful, successful)
  } else {
    (&mut figures.failed, failed)
  };
  *transactions = transactions.saturating_add(1);
  *operations = operations.saturating_add(transaction.row.operations);
  let bumps = u32::from(transaction.inner_hash.is_some());
  figures.fee_bumps = figures.fee_bumps.saturating_add(bumps);
}

/// Turns the numbers of a chunk into ids of a dictionary. A name gets its id
/// when it is first needed, so names that no file mentions get none.
struct Renaming<'a, T: Record> {
  interner: Interner<T>,
  ids: Vec<Option<u32>>,
  dictionary: &'a mut Dictionary<T>,
}

impl<'a, T: Record> Renaming<'a, T> {
  fn new(interner: Interner<T>, dictionary: &'a mut Dictionary<T>) -> Self {
    Self {
      ids: vec![None; interner.names.len()],
      interner,
      dictionary,
    }
  }

  fn name(&self, number: u32) -> Result<&T> {
    let place = usize::try_from(number).ok();
    let name = place.and_then(|place| self.interner.names.get(place));
    name.ok_or_else(|| Error::Unexpected(format!("name {number} is not known")))
  }

  fn id(&mut self, number: u32) -> Result<u32> {
    let place = usize::try_from(number).unwrap_or(usize::MAX);
    if let Some(Some(id)) = self.ids.get(place) {
      return Ok(*id);
    }
    let name = self.name(number)?.clone();
    let id = self.dictionary.id_or_add(&name)?;
    if let Some(slot) = self.ids.get_mut(place) {
      *slot = Some(id);
    }
    Ok(id)
  }

  fn add_in_order(
    &mut self,
    numbers: impl Iterator<Item = u32>,
    wanted: impl Fn(&T) -> bool,
  ) -> Result<()>
  where
    T: Ord,
  {
    let mut new = Vec::new();
    for number in numbers {
      let place = usize::try_from(number).unwrap_or(usize::MAX);
      let name = self.name(number)?;
      if self.ids.get(place) == Some(&None) && wanted(name) {
        new.push((name.clone(), number));
      }
    }
    new.sort_unstable();
    for (_, number) in new {
      self.id(number)?;
    }
    Ok(())
  }

  fn id_of(&mut self, name: &T) -> Result<u32> {
    let number = self.interner.id(name);
    self.ids.resize(self.interner.names.len(), None);
    self.id(number)
  }

  /// None for a name that nothing needed so far.
  fn known(&self, name: &T) -> Option<u32> {
    let number = self.interner.ids.get(name)?;
    self.ids.get(usize::try_from(*number).ok()?).copied()?
  }

  fn used(&self) -> usize {
    self.ids.iter().flatten().count()
  }
}

struct Ids<'a> {
  addresses: Renaming<'a, Address>,
  tokens: Renaming<'a, Token>,
  functions: Renaming<'a, Function>,
}

impl Ids<'_> {
  // Names that only the sums have get their ids here, sorted, so that every run
  // gives the same ones. The accounts among them only paid for transactions
  // without a row. They come last, so that ids in rows do not grow with them.
  fn add_names_of_sums(
    &mut self,
    days: &BTreeMap<u32, Sums>,
    flows: &BTreeMap<u32, Vec<(Numbers, Flow)>>,
  ) -> Result<Bounds> {
    let holder = |((address, _), _): &(Numbers, Flow)| *address;
    let is_account = |name: &Address| matches!(name, Address::Account(_));
    for sums in days.values() {
      let mut tokens: Vec<&Token> = sums.tokens.keys().collect();
      tokens.sort_unstable();
      for token in tokens {
        self.tokens.id_of(token)?;
      }
    }
    for flows in flows.values() {
      let holders = flows.iter().map(holder);
      let other = |name: &Address| !is_account(name);
      self.addresses.add_in_order(holders, other)?;
    }
    let bounds = Bounds {
      addresses: self.addresses.dictionary.page_bound(),
      tokens: self.tokens.dictionary.page_bound(),
      functions: self.functions.dictionary.page_bound(),
    };
    let holders = flows.values().flatten().map(holder);
    self.addresses.add_in_order(holders, is_account)?;
    Ok(bounds)
  }

  fn rename(&mut self, item: &mut Item) -> Result<()> {
    let row = &mut item.row;
    row.source = self.addresses.id(row.source)?;
    row.other = row.other.map(|id| self.addresses.id(id)).transpose()?;
    if let Other::Contract(id) | Other::Pool(id) = &mut row.shape.other {
      *id = self.addresses.id(*id)?;
    }
    let sides = [&mut row.shape.sent, &mut row.shape.received];
    for side in sides.into_iter().flatten() {
      side.token = self.tokens.id(side.token)?;
    }
    if let Some(function) = &mut row.shape.function {
      *function = self.functions.id(*function)?;
    }
    for account in &mut item.accounts {
      *account = self.addresses.id(*account)?;
    }
    for used in &mut item.contracts {
      used.contract = self.addresses.id(used.contract)?;
      used.function = self.functions.id(used.function)?;
    }
    Ok(())
  }
}

struct Finisher<'a> {
  ids: Ids<'a>,
  waiting_calls: HashMap<u32, VecDeque<Call>>,
  calls: Vec<(CallKey, StoredCall)>,
  counts: Counts,
}

impl Finisher<'_> {
  // packs the items of a ledger again, with ids for names
  fn ledger(&mut self, items: &mut [Item], digest: &mut Digest) -> Result<Vec<u8>> {
    let mut packed = Packer::default();
    for item in items {
      let call = self.take_call(&item.row);
      self.ids.rename(item)?;
      if let (Some(call), Some(contract)) = (call, item.row.called()) {
        digest.merge(call.said);
        self.keep_call(contract, &call)?;
      }
      item.pack(&mut packed);
      self.counts.add_item(item);
    }
    Ok(exact(packed))
  }

  fn take_call(&mut self, row: &StoredRow) -> Option<Call> {
    let calls = self.waiting_calls.get_mut(&row.called()?)?;
    calls.pop_front_if(|call| call.position == row.position)
  }

  fn keep_call(&mut self, contract: u32, call: &Call) -> Result<()> {
    let row = u32::try_from(self.counts.rows)
      .map_err(|_| Error::Unexpected("a chunk has too many rows".to_owned()))?;
    let id_of = |address: &Address| self.ids.addresses.known(address);
    let stored = StoredCall {
      hash: call.hash,
      fee: call.fee,
      arguments: arguments::pack(&call.xdr, id_of),
    };
    self.calls.push((CallKey { contract, row }, stored));
    Ok(())
  }

  // comes after the rows, so that every account has its id already
  fn left_out(
    &mut self,
    left_out: Vec<(u32, u32)>,
    digest: &mut Digest,
  ) -> Result<Vec<(u32, u32)>> {
    let mut renamed = Vec::new();
    for (source, transactions) in left_out.into_iter().filter(|(_, count)| *count > 0) {
      let account = mark(self.ids.addresses.name(source)?);
      digest.add(&Fact::LeftOut {
        account,
        transactions,
      });
      renamed.push((self.ids.addresses.id(source)?, transactions));
    }
    renamed.sort_unstable();
    Ok(renamed)
  }

  fn days(
    &mut self,
    days: BTreeMap<u32, Sums>,
    mut flows: BTreeMap<u32, Vec<(Numbers, Flow)>>,
    digest: &mut Digest,
  ) -> Result<DaySums> {
    let mut out = DaySums::default();
    out.flows.reserve_exact(flows.values().map(Vec::len).sum());
    for (day, sums) in days {
      for (name, sums) in sums.tokens {
        let token = mark(&name);
        digest.add(&Fact::TokenDay {
          token,
          day,
          sums: &sums,
        });
        let token = self.ids.tokens.id_of(&name)?;
        out.tokens.push((TokenDay { token, day }, sums));
      }
      for (numbers, flow) in flows.remove(&day).unwrap_or_default() {
        out.flows.push(self.flow_day(day, numbers, flow, digest)?);
      }
      for (tokens, sums) in sums.pairs {
        out.pairs.push(self.pair_day(day, tokens, sums, digest)?);
      }
      digest.add(&Fact::NetworkDay(day, &sums.network));
      out.network.push((day, sums.network));
    }
    out.tokens.sort_unstable_by_key(|(key, _)| *key);
    out.flows.sort_unstable_by_key(|(key, _)| *key);
    out.pairs.sort_unstable_by_key(|(key, _)| *key);
    Ok(out)
  }

  fn flow_day(
    &mut self,
    day: u32,
    (address, token): Numbers,
    flow: Flow,
    digest: &mut Digest,
  ) -> Result<(FlowDay, Flow)> {
    digest.add(&Fact::FlowDay {
      address: mark(self.ids.addresses.name(address)?),
      token: mark(self.ids.tokens.name(token)?),
      day,
      flow: &flow,
    });
    let key = FlowDay {
      address: self.ids.addresses.id(address)?,
      token: self.ids.tokens.id(token)?,
      day,
    };
    Ok((key, flow))
  }

  fn pair_day(
    &mut self,
    day: u32,
    (one, other): (Token, Token),
    mut sums: PairSums,
    digest: &mut Digest,
  ) -> Result<(PairDay, PairSums)> {
    let marks = [mark(&one), mark(&other)];
    digest.add_pair(day, marks, &sums);
    let one = self.ids.tokens.id_of(&one)?;
    let other = self.ids.tokens.id_of(&other)?;
    if one < other {
      sums.amounts.reverse();
    }
    let key = PairDay {
      token: one.max(other),
      against: one.min(other),
      day,
    };
    Ok((key, sums))
  }

  fn finish(mut self) -> Result<(Vec<(CallKey, StoredCall)>, Counts)> {
    if self.waiting_calls.values().any(|calls| !calls.is_empty()) {
      let reason = "a call with arguments has no row";
      return Err(Error::Unexpected(reason.to_owned()));
    }
    let counts = &mut self.counts;
    add(&mut counts.calls_with_arguments, self.calls.len());
    add(&mut counts.addresses, self.ids.addresses.used());
    add(&mut counts.tokens, self.ids.tokens.used());
    add(&mut counts.functions, self.ids.functions.used());
    self.calls.sort_unstable_by_key(|(key, _)| *key);
    Ok((self.calls, self.counts))
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::model::ContractUse;
  use crate::history::sample::{FIRST_LEDGER, some_ledgers};

  fn finish(ledger: LedgerFacts) -> Finished {
    let folder = Folder::create();
    let mut chunk = Chunk::new(FIRST_LEDGER);
    chunk.add(&ledger).unwrap();
    let mut names = Dictionaries::open(folder.path(), [0; 3]).unwrap();
    chunk.finish(&mut names).unwrap().0
  }

  fn ledger_of(transaction: &Transaction, times: usize) -> LedgerFacts {
    LedgerFacts {
      transactions: vec![transaction.clone(); times],
      ..some_ledgers()[0].clone()
    }
  }

  fn transaction(listing: Listing, kind: Kind) -> Transaction {
    let source = Address::Account([1; 32]);
    Transaction {
      hash: [2; 32],
      inner_hash: None,
      fee: 100,
      listing,
      row: Row {
        succeeded: false,
        kind,
        operations: 1,
        source,
        other: None,
        sent: None,
        received: None,
        function: None,
      },
      accounts: vec![source],
      contracts: Vec::new(),
      arguments: None,
      lives: Vec::new(),
    }
  }

  #[test]
  fn only_the_newest_failed_transactions_of_an_account_have_a_row() {
    let failed = transaction(Listing::NewestOnly, Kind::Payment);
    let finished = finish(ledger_of(&failed, 130));
    let places: Vec<u32> = finished
      .items()
      .map(|item| item.row.position.place)
      .collect();
    assert_eq!(places, Vec::from_iter(30..130));
    assert_eq!(finished.left_out, [(0, 30)]);
    assert_eq!(finished.counts.newest_only, 130);
    assert_eq!(
      (finished.counts.newest_20, finished.counts.newest_500),
      (20, 130)
    );
    assert_eq!(finished.hashes.len(), 130);
  }

  #[test]
  fn an_account_without_a_row_keeps_its_flows() {
    let ledger = LedgerFacts {
      transactions: Vec::new(),
      ..some_ledgers()[0].clone()
    };
    let flows = ledger.flows.clone();
    let folder = Folder::create();
    let mut names = Dictionaries::open(folder.path(), [0; 3]).unwrap();
    let mut chunk = Chunk::new(FIRST_LEDGER);
    chunk.add(&ledger).unwrap();
    let found = chunk.finish(&mut names).unwrap().0.days.flows;
    assert_eq!(found.len(), flows.len());
    for ((address, token), flow) in flows {
      let key = FlowDay {
        address: names.addresses.id(&address).unwrap().unwrap(),
        token: names.tokens.id(&token).unwrap().unwrap(),
        day: day_of(ledger.close_time),
      };
      assert!(found.contains(&(key, flow)));
    }
  }

  #[test]
  fn only_the_newest_calls_of_a_contract_are_kept() {
    let contract = [3; 32];
    let mut call = transaction(Listing::Always, Kind::ContractCall);
    call.row.other = Some(Address::Contract(contract));
    call.row.function = Some(b"harvest".to_vec());
    call.contracts = vec![ContractUse {
      contract,
      function: b"harvest".to_vec(),
      direct: true,
    }];
    call.arguments = Some(vec![7; 4]);
    call.inner_hash = Some([4; 32]);
    let finished = finish(ledger_of(&call, NEWEST_CALLS + 5));
    for (_, stored) in &finished.calls {
      assert_eq!((stored.hash, stored.fee), ([2; 32], 100));
    }
    let rows: Vec<u32> = finished.calls.iter().map(|(key, _)| key.row).collect();
    let last = u32::try_from(NEWEST_CALLS).unwrap() + 5;
    assert_eq!(rows, Vec::from_iter(5..last));
    assert_eq!(finished.counts.rows, u64::from(last));
  }
}
