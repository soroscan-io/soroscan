use std::hash::{BuildHasher, Hash};

use foldhash::quality::FixedState;

use crate::history::blocks::Part;
use crate::history::dictionary::Function;
use crate::history::flows::Flow;
use crate::history::model::{Address, Amount, LifeEvent, Listing, Side, Transaction};
use crate::history::rows::{Position, StoredRow};
use crate::history::segment::distinct;
use crate::history::sums::{NetworkSums, PairSums, TokenSums, Total};

/// A number that stands for a value: equal for equal values, and as good as
/// never for others.
pub fn mark(value: &impl Hash) -> u64 {
  FixedState::default().hash_one(value)
}

/// One thing that the index says, with marks in place of names. What a ledger
/// said and what the finished files say must be the same facts.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Fact<'a> {
  Row(RowFact),
  Account {
    position: Position,
    account: u64,
  },
  Contract {
    position: Position,
    contract: u64,
    function: u64,
    direct: bool,
  },
  Token {
    position: Position,
    token: u64,
  },
  /// What a direct call says beside its row.
  Call {
    position: Position,
    contract: u64,
    hash: [u8; 32],
    fee: i64,
    arguments: &'a [u8],
  },
  /// Something that a transaction did to a life.
  Life {
    position: Position,
    hash: [u8; 32],
    source: Address,
    called: Option<([u8; 32], &'a [u8])>,
    event: &'a LifeEvent,
  },
  LeftOut {
    account: u64,
    transactions: u32,
  },
  NetworkDay(u32, &'a NetworkSums),
  TokenDay {
    token: u64,
    day: u32,
    sums: &'a TokenSums,
  },
  FlowDay {
    address: u64,
    token: u64,
    day: u32,
    flow: &'a Flow,
  },
  /// What a pair says of one of its tokens. The other one has a fact too.
  PairDay {
    token: u64,
    against: u64,
    day: u32,
    trades: u64,
    amount: Total,
  },
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RowFact {
  pub position: Position,
  pub always: bool,
  pub succeeded: bool,
  pub kind: u8,
  pub operations: u32,
  pub source: u64,
  pub other: Option<u64>,
  pub sent: Option<(u64, Amount)>,
  pub received: Option<(u64, Amount)>,
  pub function: Option<u64>,
}

/// The sum of facts in any order. Parts of a segment tell them in another
/// order than the ledgers did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Digest(pub u64);

impl Digest {
  pub fn add(&mut self, fact: &Fact<'_>) {
    self.0 = self.0.wrapping_add(mark(fact));
  }

  pub fn merge(&mut self, other: Self) {
    self.0 = self.0.wrapping_add(other.0);
  }

  /// The marks are those of the tokens in the order of their amounts.
  pub fn add_pair(&mut self, day: u32, [one, other]: [u64; 2], sums: &PairSums) {
    for ((token, against), amount) in [(one, other), (other, one)].into_iter().zip(sums.amounts) {
      self.add(&Fact::PairDay {
        token,
        against,
        day,
        trades: sums.trades,
        amount,
      });
    }
  }

  /// Everything that rows and lists must say about a transaction.
  pub fn of(position: Position, transaction: &Transaction) -> Self {
    let row = &transaction.row;
    let side = |side: Side| (mark(&side.token), side.amount);
    let function = |name: &Vec<u8>| mark(&Function(name.clone()));
    let mut digest = Self::default();
    digest.add(&Fact::Row(RowFact {
      position,
      always: transaction.listing == Listing::Always,
      succeeded: row.succeeded,
      kind: row.kind.code(),
      operations: row.operations,
      source: mark(&row.source),
      other: row.other.as_ref().map(mark),
      sent: row.sent.map(side),
      received: row.received.map(side),
      function: row.function.as_ref().map(function),
    }));
    for account in &transaction.accounts {
      let account = mark(account);
      digest.add(&Fact::Account { position, account });
    }
    for used in &transaction.contracts {
      digest.add(&Fact::Contract {
        position,
        contract: mark(&Address::Contract(used.contract)),
        function: function(&used.function),
        direct: used.direct,
      });
    }
    let sent = row.sent.map(|side| side.token);
    let received = row.received.map(|side| side.token);
    for token in [sent, received.filter(|token| Some(*token) != sent)] {
      if let Some(token) = token.as_ref().map(mark) {
        digest.add(&Fact::Token { position, token });
      }
    }
    digest
  }

  /// Everything that must be kept of a direct call beside its row.
  pub fn of_call(position: Position, transaction: &Transaction) -> Self {
    let mut digest = Self::default();
    let contract = transaction.row.other.as_ref().map(mark);
    if let (Some(contract), Some(arguments)) = (contract, &transaction.arguments) {
      digest.add(&Fact::Call {
        position,
        contract,
        hash: transaction.hash,
        fee: transaction.fee,
        arguments,
      });
    }
    digest
  }

  /// Everything that must be kept of what a transaction did to lives.
  pub fn of_lives(position: Position, transaction: &Transaction) -> Self {
    let mut digest = Self::default();
    for event in &transaction.lives {
      digest.add(&Fact::Life {
        position,
        hash: transaction.hash,
        source: transaction.row.source,
        called: transaction.called(),
        event,
      });
    }
    digest
  }
}

/// What rows say about who stands in their block, minus what lists say about
/// it. A list names a block when its id stands in one of the rows there; a
/// reader then finds the rows by looking at them.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Standing(u64);

impl Standing {
  pub fn add_rows(&mut self, block: usize, rows: &[StoredRow]) {
    let accounts = rows.iter().flat_map(StoredRow::accounts);
    self.add(Part::Accounts, accounts.flatten().collect(), block);
    let called = rows.iter().filter_map(StoredRow::called);
    self.add(Part::Contracts, called.collect(), block);
    let tokens = rows.iter().flat_map(StoredRow::tokens);
    self.add(Part::Tokens, tokens.flatten().collect(), block);
  }

  fn add(&mut self, part: Part, mut ids: Vec<u32>, block: usize) {
    for id in distinct(&mut ids) {
      self.0 = self.0.wrapping_add(mark(&(part, id, block)));
    }
  }

  pub fn remove(&mut self, part: Part, id: u32, block: u32) {
    let block = usize::try_from(block).unwrap_or(usize::MAX);
    self.0 = self.0.wrapping_sub(mark(&(part, id, block)));
  }
}
