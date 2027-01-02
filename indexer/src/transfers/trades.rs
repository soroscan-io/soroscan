use stellar_xdr::{
  ClaimAtom, ContractEvent, ManageBuyOfferResult, ManageSellOfferResult, OperationResultTr,
  PathPaymentStrictReceiveResult, PathPaymentStrictSendResult, PublicKey,
};

use crate::error::{Error, Result};
use crate::history::events::movement;
use crate::history::model::{Address, Token};
use crate::transfers::transfer::{Moment, Money, Transfer, Way};

/// What somebody gave, and what he got for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Trade {
  /// Who had offered it. None for a pool, which mixes the money of its owners.
  owner: Option<Address>,
  gave: Money,
  got: Money,
}

impl Trade {
  fn of(atom: &ClaimAtom) -> Self {
    let money = |token: Token, amount: i64| Money {
      token,
      amount: amount.into(),
    };
    match atom {
      ClaimAtom::V0(atom) => Self {
        owner: Some(Address::Account(atom.seller_ed25519.0)),
        gave: money((&atom.asset_sold).into(), atom.amount_sold),
        got: money((&atom.asset_bought).into(), atom.amount_bought),
      },
      ClaimAtom::OrderBook(atom) => {
        let PublicKey::PublicKeyTypeEd25519(owner) = &atom.seller_id.0;
        Self {
          owner: Some(Address::Account(owner.0)),
          gave: money((&atom.asset_sold).into(), atom.amount_sold),
          got: money((&atom.asset_bought).into(), atom.amount_bought),
        }
      }
      ClaimAtom::LiquidityPool(atom) => Self {
        owner: None,
        gave: money((&atom.asset_sold).into(), atom.amount_sold),
        got: money((&atom.asset_bought).into(), atom.amount_bought),
      },
    }
  }
}

/// The trades of one operation, in the order in which they were made.
pub struct Trades {
  trades: Vec<Trade>,
  /// The one that all of them were made for. None if he issues every token in
  /// them, because then no event names him.
  pub taker: Option<Address>,
}

// None for an operation that did not get as far as to trade
fn atoms(result: &OperationResultTr) -> Option<&[ClaimAtom]> {
  if let OperationResultTr::PathPaymentStrictReceive(result) = result
    && let PathPaymentStrictReceiveResult::Success(done) = result
  {
    return Some(&done.offers);
  }
  if let OperationResultTr::PathPaymentStrictSend(result) = result
    && let PathPaymentStrictSendResult::Success(done) = result
  {
    return Some(&done.offers);
  }
  if let OperationResultTr::ManageSellOffer(result)
  | OperationResultTr::CreatePassiveSellOffer(result) = result
    && let ManageSellOfferResult::Success(done) = result
  {
    return Some(&done.offers_claimed);
  }
  if let OperationResultTr::ManageBuyOffer(result) = result
    && let ManageBuyOfferResult::Success(done) = result
  {
    return Some(&done.offers_claimed);
  }
  None
}

impl Trades {
  /// The events of an operation are two for each trade, first what its taker
  /// gave and then what he got, and `after` of them follow.
  pub fn read(result: &OperationResultTr, events: &[ContractEvent], after: usize) -> Result<Self> {
    let atoms = atoms(result);
    let atoms = atoms.ok_or_else(|| Error::Unexpected("a trade without a result".to_owned()))?;
    let trades: Vec<Trade> = atoms.iter().map(Trade::of).collect();
    if events.len() != trades.len().saturating_mul(2).saturating_add(after) {
      let reason = format!("{} trades have {} events", trades.len(), events.len());
      return Err(Error::Unexpected(reason));
    }
    let mut taker = None;
    for (number, event) in events
      .iter()
      .enumerate()
      .take(events.len().saturating_sub(after))
    {
      let movement = movement(event)?;
      taker = movement.and_then(|it| if number % 2 == 0 { it.from } else { it.to });
      if taker.is_some() {
        break;
      }
    }
    Ok(Self { trades, taker })
  }

  /// What the taker gave for everything: a path starts with all trades that
  /// take the token he pays with.
  pub fn paid(&self) -> Option<Money> {
    let token = self.trades.first()?.got.token;
    let start = self
      .trades
      .iter()
      .take_while(|trade| trade.got.token == token);
    Some(Money {
      token,
      amount: start.map(|trade| trade.got.amount).sum(),
    })
  }

  // the offers that one operation takes all sell the same token
  fn bought(&self) -> Option<Money> {
    let token = self.trades.first()?.gave.token;
    Some(Money {
      token,
      amount: self.trades.iter().map(|trade| trade.gave.amount).sum(),
    })
  }

  /// For everybody whose offer was taken what it gave and got him.
  pub fn of_owners(&self, moment: Moment) -> impl Iterator<Item = Transfer> {
    let events = (0u32..).step_by(2);
    events.zip(&self.trades).filter_map(move |(event, trade)| {
      let owner = trade.owner?;
      Some(exchanged(
        owner,
        Moment { event, ..moment },
        trade.gave,
        trade.got,
      ))
    })
  }

  /// The same for the one who took them.
  pub fn of_taker(&self, moment: Moment) -> Option<Transfer> {
    let last = self.trades.len().checked_mul(2)?.checked_sub(1)?;
    let event = u32::try_from(last).ok()?;
    let moment = Moment { event, ..moment };
    Some(exchanged(self.taker?, moment, self.paid()?, self.bought()?))
  }
}

fn exchanged(owner: Address, moment: Moment, sent: Money, received: Money) -> Transfer {
  Transfer {
    moment,
    way: Way::Trade,
    from: Some(owner),
    to: Some(owner),
    sent,
    received,
  }
}
