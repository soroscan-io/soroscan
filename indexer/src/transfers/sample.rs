use futures_util::stream::iter;
use proptest::prelude::*;

use crate::history::file::tests::Folder;
use crate::history::model::{Address, Token};
use crate::history::room::Room;
use crate::transfers::extract::LedgerTransfers;
use crate::transfers::store::{Index, Store};
use crate::transfers::transfer::{Moment, Money, Transfer, Way};

pub const FIRST: u32 = 100;
pub const PARTIES: u8 = 6;

/// The first four are accounts, the last two contracts.
pub fn party(number: u8) -> Address {
  if number < 4 {
    Address::Account([number; 32])
  } else {
    Address::Contract([number; 32])
  }
}

pub fn token(number: u8) -> Token {
  if number == 0 {
    Token::Native
  } else {
    Token::Contract([number; 32])
  }
}

pub fn money(number: u8, amount: i128) -> Money {
  Money {
    token: token(number),
    amount,
  }
}

/// A transfer that stands alone at this moment.
pub fn transfer(ledger: u32, place: u32, from: u8, to: u8, amount: i128) -> Transfer {
  Transfer {
    moment: Moment {
      ledger,
      place,
      operation: 0,
      event: 0,
    },
    way: Way::Payment,
    from: Some(party(from)),
    to: Some(party(to)),
    sent: money(0, amount),
    received: money(0, amount),
  }
}

prop_compose! {
  // few ledgers and parties, so that money meets again
  fn any_transfer()(
    ledger in FIRST..FIRST + 12,
    place in 0..3u32,
    operation in 0..2u32,
    event in 0..4u32,
    from in 0..=PARTIES,
    to in 0..=PARTIES,
    asset in prop_oneof![4 => Just(0u8), 1 => Just(1u8)],
    amount in prop_oneof![8 => 0..50i128, 1 => any::<i128>().prop_map(|amount| amount / 1000)],
    is_gone in prop::bool::weighted(0.1),
    traded in prop::option::weighted(0.3, (0..2u8, 0..50i128)),
  ) -> Transfer {
    let sent = money(asset, amount);
    // only accounts trade, and with amounts of 64 bits
    let traded = traded.filter(|_| from < 4 && i64::try_from(amount).is_ok_and(|it| it >= 0));

    Transfer {
      moment: Moment { ledger, place, operation, event },
      way: if to == PARTIES || (is_gone && from < PARTIES) { Way::Destroyed } else { Way::Payment },
      from: (from < PARTIES).then(|| party(from)),
      to: (to < PARTIES).then(|| party(to)),
      sent,
      received: traded.map_or(sent, |(asset, amount)| money(asset, amount)),
    }
  }
}

pub fn some_transfers() -> impl Strategy<Value = Vec<Transfer>> {
  prop::collection::vec(any_transfer(), 0..120).prop_map(|mut transfers| {
    transfers.retain(|it| it.from != it.to || it.sent != it.received);
    transfers.sort_by_key(|transfer| transfer.moment);
    transfers.dedup_by_key(|transfer| transfer.moment);
    transfers
  })
}

pub fn ledgers(transfers: &[Transfer], last: u32) -> Vec<LedgerTransfers> {
  let hash = |sequence: u32| [sequence.to_le_bytes()[0]; 32];
  let ledgers = (FIRST..=last).map(|sequence| LedgerTransfers {
    sequence,
    hash: hash(sequence),
    previous_hash: hash(sequence - 1),
    close_time: 1_700_000_000 + u64::from(sequence) * 5,
    transfers: transfers
      .iter()
      .filter(|transfer| transfer.moment.ledger == sequence)
      .copied()
      .collect(),
  });
  ledgers.collect()
}

pub fn room(folder: &Folder) -> Room {
  Room {
    folder: folder.path().to_owned(),
    keep_free: None,
  }
}

/// An index in segments of so many ledgers each.
pub fn built(folder: &Folder, transfers: &[Transfer], last: u32, each: usize) -> Index {
  let mut store = Store::open(room(folder)).unwrap();
  let runtime = tokio::runtime::Builder::new_current_thread()
    .build()
    .unwrap();
  for part in ledgers(transfers, last).chunks(each) {
    let (first, last) = (part[0].sequence, part[part.len() - 1].sequence);
    let stream = iter(part.iter().cloned().map(Ok));
    store = runtime.block_on(store.build(stream, first, last)).unwrap();
  }
  Index::open(folder.path()).unwrap()
}
