use std::fmt;
use std::hash::Hash;

use foldhash::HashMap;

use crate::history::claims::Claim;
use crate::history::events::{Movement, MovementKind};
use crate::history::model::Token;

/// Names of the operations by their number in the protocol.
pub const OPERATIONS: [&str; 27] = [
  "create_account",
  "payment",
  "path_payment_strict_receive",
  "manage_sell_offer",
  "create_passive_sell_offer",
  "set_options",
  "change_trust",
  "allow_trust",
  "account_merge",
  "inflation",
  "manage_data",
  "bump_sequence",
  "manage_buy_offer",
  "path_payment_strict_send",
  "create_claimable_balance",
  "claim_claimable_balance",
  "begin_sponsoring_future_reserves",
  "end_sponsoring_future_reserves",
  "revoke_sponsorship",
  "clawback",
  "clawback_claimable_balance",
  "set_trust_line_flags",
  "liquidity_pool_deposit",
  "liquidity_pool_withdraw",
  "invoke_host_function",
  "extend_footprint_ttl",
  "restore_footprint",
];

/// Exact sum of amounts: `high * 2^64 + low`. A plain i128 could overflow on
/// the way although the final sum fits.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Total {
  pub high: i128,
  pub low: u64,
}

impl Total {
  pub fn add(&mut self, amount: i128) {
    self.merge(amount.into());
  }

  pub fn subtract(&mut self, amount: i128) {
    // flipping every bit gives -amount - 1, and never overflows
    self.add(!amount);
    self.add(1);
  }

  pub fn merge(&mut self, other: Self) {
    let (low, carries) = self.low.overflowing_add(other.low);
    self.low = low;
    // each amount adds less than 2^64 here, so this cannot run over
    self.high = self
      .high
      .saturating_add(other.high)
      .saturating_add(i128::from(carries));
  }

  /// None when the sum does not fit.
  pub fn fitting(self) -> Option<i128> {
    let high = i64::try_from(self.high).ok()?;
    Some((i128::from(high) << 64) | i128::from(self.low))
  }

  pub fn negated(self) -> Self {
    let (low, borrows) = self.low.overflowing_neg();
    let high = if borrows {
      !self.high
    } else {
      self.high.saturating_neg()
    };
    Self { high, low }
  }

  pub fn is_negative(self) -> bool {
    self.high < 0
  }

  pub fn is_positive(self) -> bool {
    !self.is_negative() && self != Self::default()
  }
}

impl From<i128> for Total {
  fn from(amount: i128) -> Self {
    let [low, high] = halves(amount);
    Self {
      high: i128::from(i64::from_le_bytes(high)),
      low: u64::from_le_bytes(low),
    }
  }
}

impl fmt::Display for Total {
  fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
    match self.fitting() {
      Some(sum) => sum.fmt(out),
      None => out.write_str("overflow"),
    }
  }
}

fn halves(amount: i128) -> [[u8; 8]; 2] {
  let mut halves = [[0; 8]; 2];
  for (byte, slot) in amount.to_le_bytes().iter().zip(halves.iter_mut().flatten()) {
    *slot = *byte;
  }
  halves
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Tally {
  pub count: u64,
  pub total: Total,
}

impl Tally {
  pub fn add(&mut self, amount: i128) {
    self.count = self.count.saturating_add(1);
    self.total.add(amount);
  }

  pub fn merge(&mut self, other: Self) {
    self.count = self.count.saturating_add(other.count);
    self.total.merge(other.total);
  }
}

/// Pairs count successful ones first, then failed ones.
#[derive(Debug, Default, Clone, PartialEq, Eq, Hash)]
pub struct NetworkSums {
  pub transactions: [u64; 2],
  pub operations: [[u64; 2]; OPERATIONS.len()],
  /// What the payers lost: charged minus refunded.
  pub fees: Total,
  pub accounts_created: u64,
  pub accounts_removed: u64,
}

impl NetworkSums {
  pub fn merge(&mut self, other: &Self) {
    let own = self
      .transactions
      .iter_mut()
      .chain(self.operations.iter_mut().flatten());
    let added = other
      .transactions
      .iter()
      .chain(other.operations.iter().flatten());
    for (own, added) in own.zip(added) {
      *own = own.saturating_add(*added);
    }
    self.fees.merge(other.fees);
    self.accounts_created = self.accounts_created.saturating_add(other.accounts_created);
    self.accounts_removed = self.accounts_removed.saturating_add(other.accounts_removed);
  }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TokenSums {
  pub transfers: Tally,
  pub minted: Tally,
  pub burned: Tally,
  pub clawed_back: Tally,
  pub trades: Tally,
  pub trust_lines_added: u64,
  pub trust_lines_removed: u64,
}

impl TokenSums {
  pub fn tallies(&self) -> [&Tally; 5] {
    [
      &self.transfers,
      &self.minted,
      &self.burned,
      &self.clawed_back,
      &self.trades,
    ]
  }

  pub fn tallies_mut(&mut self) -> [&mut Tally; 5] {
    [
      &mut self.transfers,
      &mut self.minted,
      &mut self.burned,
      &mut self.clawed_back,
      &mut self.trades,
    ]
  }

  pub fn merge(&mut self, other: &Self) {
    for (own, added) in self.tallies_mut().into_iter().zip(other.tallies()) {
      own.merge(*added);
    }
    self.trust_lines_added = self
      .trust_lines_added
      .saturating_add(other.trust_lines_added);
    self.trust_lines_removed = self
      .trust_lines_removed
      .saturating_add(other.trust_lines_removed);
  }
}

/// Trades of two tokens for each other.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PairSums {
  pub trades: u64,
  /// How much of each token changed hands, in the order of the key.
  pub amounts: [Total; 2],
}

impl PairSums {
  pub fn merge(&mut self, other: &Self) {
    self.trades = self.trades.saturating_add(other.trades);
    for (own, added) in self.amounts.iter_mut().zip(other.amounts) {
      own.merge(added);
    }
  }
}

/// What is counted per day of the network, its tokens and their markets.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Sums {
  pub network: NetworkSums,
  pub tokens: HashMap<Token, TokenSums>,
  /// The smaller token comes first in a key.
  pub pairs: HashMap<(Token, Token), PairSums>,
}

impl Sums {
  pub fn count_movement(&mut self, movement: &Movement) {
    let token = self.tokens.entry(movement.token).or_default();
    let tally = match movement.kind {
      MovementKind::Transfer => &mut token.transfers,
      MovementKind::Mint => &mut token.minted,
      MovementKind::Burn => &mut token.burned,
      MovementKind::Clawback => &mut token.clawed_back,
    };
    tally.add(movement.amount);
  }

  /// Counts a trade for each of its tokens, and once for both together.
  pub fn count_trade(&mut self, trade: &Claim) {
    let mut sides = [
      (trade.sold, trade.amount_sold),
      (trade.bought, trade.amount_bought),
    ];
    sides.sort_by_key(|(token, _)| *token);
    for (token, amount) in sides {
      let token = self.tokens.entry(token).or_default();
      token.trades.add(amount.into());
    }
    let pair = self.pairs.entry(sides.map(|(token, _)| token).into());
    let pair = pair.or_default();
    pair.trades = pair.trades.saturating_add(1);
    for (total, (_, amount)) in pair.amounts.iter_mut().zip(sides) {
      total.add(amount.into());
    }
  }

  pub fn merge(&mut self, other: &Self) {
    self.network.merge(&other.network);
    merge_maps(&mut self.tokens, &other.tokens, TokenSums::merge);
    merge_maps(&mut self.pairs, &other.pairs, PairSums::merge);
  }
}

fn merge_maps<K: Copy + Eq + Hash, V: Default>(
  own: &mut HashMap<K, V>,
  added: &HashMap<K, V>,
  merge: fn(&mut V, &V),
) {
  for (key, value) in added {
    merge(own.entry(*key).or_default(), value);
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::model::Address;
  use proptest::prelude::*;

  #[test]
  fn a_sum_may_leave_the_range_and_come_back() {
    let mut total = Total::default();
    for amount in [i128::MAX, i128::MAX, 5] {
      total.add(amount);
    }
    assert_eq!(total.fitting(), None);
    for amount in [i128::MAX, i128::MAX] {
      total.subtract(amount);
    }
    assert_eq!(total.fitting(), Some(5));
  }

  #[test]
  fn the_smallest_amount_can_be_taken_away() {
    let mut total = Total::default();
    total.subtract(i128::MIN);
    assert_eq!(total.fitting(), None);
    assert!(!total.is_negative());
    total.add(-1);
    assert_eq!(total.fitting(), Some(i128::MAX));
  }

  #[test]
  fn a_pair_is_the_same_whichever_token_is_sold() {
    let other = Token::Contract([3; 32]);
    let trade = |sold, amount_sold, bought, amount_bought| Claim {
      seller: Address::Account([1; 32]),
      sold,
      amount_sold,
      bought,
      amount_bought,
    };
    let mut sums = Sums::default();
    sums.count_trade(&trade(Token::Native, 10, other, 3));
    let mut more = Sums::default();
    more.count_trade(&trade(other, 4, Token::Native, 15));
    sums.merge(&more);

    let pair = sums.pairs.get(&(Token::Native, other)).unwrap();
    let amounts = pair.amounts.map(|total| total.fitting().unwrap());
    assert_eq!((sums.pairs.len(), pair.trades, amounts), (1, 2, [25, 7]));
    let trades = sums.tokens.get(&other).unwrap().trades;
    assert_eq!((trades.count, trades.total.fitting()), (2, Some(7)));
  }

  proptest! {
    #[test]
    fn adding_and_taking_away_match_plain_numbers(
      steps in prop::collection::vec((any::<bool>(), -(1i128 << 100)..1i128 << 100), 0..50)
    ) {
      let mut total = Total::default();
      let mut plain = 0i128;
      for (add, amount) in steps {
        if add {
          total.add(amount);
          plain += amount;
        } else {
          total.subtract(amount);
          plain -= amount;
        }
        prop_assert_eq!(total.fitting(), Some(plain));
        prop_assert_eq!(total.negated().fitting(), Some(-plain));
        prop_assert_eq!((total.is_negative(), total.is_positive()), (plain < 0, plain > 0));
      }
    }
  }
}
