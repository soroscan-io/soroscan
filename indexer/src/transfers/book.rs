use std::path::Path;

use crate::error::{Error, Result};
use crate::history::dictionary::{Dictionary, Growth};
use crate::history::model::{Address, Token};
use crate::transfers::list::{Line, Side, Traded};
use crate::transfers::transfer::{Moment, Money, Transfer, Way};

/// What the numbers in the lists stand for. Number 0 is nobody, so an address
/// has one more than its place in the dictionary.
pub struct Names {
  addresses: Dictionary<Address>,
  tokens: Dictionary<Token>,
}

impl Names {
  /// Opens them as they were when they had these lengths in pages.
  pub fn open(folder: &Path, [addresses, tokens]: [u32; 2]) -> Result<Self> {
    Ok(Self {
      addresses: Dictionary::open(folder.join("addresses"), addresses)?,
      tokens: Dictionary::open(folder.join("tokens"), tokens)?,
    })
  }

  pub fn save(&mut self) -> Result<[Growth; 2]> {
    Ok([self.addresses.save()?, self.tokens.save()?])
  }

  /// None for an address that never had a transfer.
  pub fn number(&self, address: &Address) -> Result<Option<u32>> {
    let id = self.addresses.id(address)?;
    Ok(id.map(|id| id.saturating_add(1)))
  }

  fn number_or_add(&mut self, address: Option<Address>) -> Result<u32> {
    let Some(address) = address else {
      return Ok(0);
    };
    let number = self.addresses.id_or_add(&address)?.checked_add(1);
    number.ok_or_else(|| Error::Unexpected("there are too many addresses".to_owned()))
  }

  fn sum(&mut self, money: &Money) -> Result<Sum> {
    Ok(Sum {
      token: self.tokens.id_or_add(&money.token)?,
      amount: money.amount,
    })
  }

  pub fn address(&self, number: u32) -> Result<Option<Address>> {
    let id = number.checked_sub(1);
    id.map(|id| self.addresses.get(id)).transpose()
  }

  pub fn token(&self, number: u32) -> Result<Token> {
    self.tokens.get(number)
  }

  /// The transfer that a line of this side stands for.
  pub fn transfer(&self, side: Side, line: &Line) -> Result<Transfer> {
    let party = self.address(line.party)?;
    let other = self.address(line.other)?;
    let own = Money {
      token: self.token(line.token)?,
      amount: line.amount,
    };
    let there = match line.traded {
      Some(Traded { token, amount }) => Money {
        token: self.token(token)?,
        amount,
      },
      None => own,
    };
    let ((from, sent), (to, received)) = match side {
      Side::Sent => ((party, own), (other, there)),
      Side::Received => ((other, there), (party, own)),
    };
    Ok(Transfer {
      moment: line.moment,
      way: line.way,
      from,
      to,
      sent,
      received,
    })
  }
}

// one transfer, which both lists are made of
#[derive(Clone, Copy)]
struct Entry {
  from: u32,
  to: u32,
  moment: Moment,
  way: Way,
  sent: Sum,
  received: Sum,
}

// a token by its number, and how much of it
type Sum = Traded;

impl Entry {
  fn party(&self, side: Side) -> u32 {
    match side {
      Side::Sent => self.from,
      Side::Received => self.to,
    }
  }
}

/// The transfers of a segment while it is made. They wait in memory, 96 bytes
/// each.
#[derive(Default)]
pub struct Book(Vec<Entry>);

impl Book {
  pub fn add(&mut self, names: &mut Names, transfer: &Transfer) -> Result<()> {
    self.0.push(Entry {
      from: names.number_or_add(transfer.from)?,
      to: names.number_or_add(transfer.to)?,
      moment: transfer.moment,
      way: transfer.way,
      sent: names.sum(&transfer.sent)?,
      received: names.sum(&transfer.received)?,
    });
    Ok(())
  }

  pub fn count(&self) -> usize {
    self.0.len()
  }

  pub fn sort(&mut self, side: Side) {
    self
      .0
      .sort_unstable_by_key(|entry| (entry.party(side), entry.moment));
  }

  /// The lines of a side, in the order in which the book was sorted last.
  pub fn lines(&self, side: Side) -> impl Iterator<Item = Line> {
    let entries = self.0.iter().filter(move |entry| entry.party(side) > 0);
    entries.map(move |entry| {
      let (party, own, other, there) = match side {
        Side::Sent => (entry.from, entry.sent, entry.to, entry.received),
        Side::Received => (entry.to, entry.received, entry.from, entry.sent),
      };
      Line {
        party,
        moment: entry.moment,
        other,
        token: own.token,
        way: entry.way,
        amount: own.amount,
        traded: (there != own).then_some(there),
      }
    })
  }
}
