use crate::error::{Result, ledger_error};
use crate::history::ledger::LedgerFacts;

/// What the next ledger is compared with: the end of the ledger before it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Chain {
  pub last: Option<Link>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Link {
  pub sequence: u32,
  pub hash: [u8; 32],
  /// The transactions of the next ledger run under this version, also when
  /// that ledger announces another one.
  pub protocol: u32,
  pub fee_pool: i64,
  pub total_coins: i64,
}

// a fault of protocol 23 destroyed this many stroops, and the upgrade in this
// ledger gave them back to the fee pool
const GIVEN_BACK: (u32, i128) = (59_501_299, 31_879_035);

impl Link {
  /// Ledger 1, which no archive holds because nothing happened in it.
  pub const GENESIS: Self = Self {
    sequence: 1,
    hash: [
      0x39, 0xc2, 0xa3, 0xcd, 0x41, 0x41, 0xb2, 0x85, 0x3e, 0x70, 0xd8, 0x46, 0x01, 0xfa, 0xa4,
      0x47, 0x44, 0x66, 0x03, 0x34, 0xb4, 0x8f, 0x32, 0x28, 0xe0, 0x30, 0x93, 0x42, 0xe3, 0xf4,
      0xeb, 0x48,
    ],
    protocol: 0,
    fee_pool: 0,
    total_coins: 1_000_000_000_000_000_000,
  };

  // the yearly rate of 1 percent, for the week between two runs of inflation
  fn new_coins(&self, next: &LedgerFacts) -> i128 {
    if next.inflation.is_none() {
      return 0;
    }
    i128::from(self.total_coins).saturating_mul(190_721) / 1_000_000_000
  }

  fn total_coins_after(&self, next: &LedgerFacts) -> i128 {
    // the first versions counted what was paid out, not what was new
    let added = if self.protocol < 8 {
      paid_out(next)
    } else {
      self.new_coins(next)
    };
    i128::from(self.total_coins).saturating_add(added)
  }

  // what nobody received stays in the pool
  fn fee_pool_after(&self, next: &LedgerFacts) -> i128 {
    let (ledger, given_back) = GIVEN_BACK;
    let given_back = if next.sequence == ledger {
      given_back
    } else {
      0
    };
    let fees = next.sums.network.fees.fitting().unwrap_or(i128::MAX);
    i128::from(self.fee_pool)
      .saturating_add(fees)
      .saturating_add(self.new_coins(next))
      .saturating_sub(paid_out(next))
      .saturating_add(given_back)
  }
}

fn paid_out(ledger: &LedgerFacts) -> i128 {
  ledger.inflation.unwrap_or(0).into()
}

impl From<&LedgerFacts> for Link {
  fn from(ledger: &LedgerFacts) -> Self {
    Self {
      sequence: ledger.sequence,
      hash: ledger.hash,
      protocol: ledger.protocol,
      fee_pool: ledger.fee_pool,
      total_coins: ledger.total_coins,
    }
  }
}

impl Chain {
  pub fn after(link: Link) -> Self {
    Self { last: Some(link) }
  }

  /// Fails when the ledger does not follow the one before it, or when its
  /// coins or its fee pool are not what its transactions made of them, which
  /// means that something was read wrong. After a gap nothing is compared.
  pub fn extend(&mut self, ledger: &LedgerFacts) -> Result<()> {
    let sequence = ledger.sequence;
    let before = self
      .last
      .replace(ledger.into())
      .filter(|before| before.sequence.checked_add(1) == Some(sequence));
    let Some(before) = before else {
      return Ok(());
    };
    if before.hash != ledger.previous_hash {
      let reason = "does not follow the ledger before it";
      return Err(ledger_error(sequence, reason));
    }
    let (said, wanted) = (ledger.total_coins, before.total_coins_after(ledger));
    if i128::from(said) != wanted {
      let reason = format!("has {said} stroops in all, but its transactions lead to {wanted}");
      return Err(ledger_error(sequence, reason));
    }
    let (said, wanted) = (ledger.fee_pool, before.fee_pool_after(ledger));
    if i128::from(said) != wanted {
      let reason = format!("has a fee pool of {said}, but its transactions lead to {wanted}");
      return Err(ledger_error(sequence, reason));
    }
    Ok(())
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::sums::Sums;

  const COINS: i64 = Link::GENESIS.total_coins;
  const NEW_COINS: i64 = 190_721_000_000_000;

  fn next(before: Link, fees: i128, fee_pool: i64) -> LedgerFacts {
    let mut sums = Sums::default();
    sums.network.fees.add(fees);
    LedgerFacts {
      sequence: before.sequence + 1,
      hash: [7; 32],
      previous_hash: before.hash,
      protocol: before.protocol,
      close_time: 0,
      fee_pool,
      total_coins: before.total_coins,
      inflation: None,
      transactions: Vec::new(),
      sums,
      flows: Vec::new(),
      differences: Vec::new(),
    }
  }

  fn follows(before: Link, ledger: &LedgerFacts) -> bool {
    Chain::after(before).extend(ledger).is_ok()
  }

  #[test]
  fn a_ledger_of_another_chain_is_refused() {
    let mut ledger = next(Link::GENESIS, 0, 0);
    assert!(follows(Link::GENESIS, &ledger));
    ledger.previous_hash = [1; 32];
    assert!(!follows(Link::GENESIS, &ledger));
  }

  #[test]
  fn the_fee_pool_gains_what_transactions_pay() {
    let mut chain = Chain::after(Link::GENESIS);
    chain.extend(&next(Link::GENESIS, 300, 300)).unwrap();
    let second = chain.last.unwrap();
    assert!(follows(second, &next(second, 100, 400)));
    assert!(!follows(second, &next(second, 100, 401)));
    assert!(!follows(second, &next(second, 101, 400)));
  }

  #[test]
  fn one_ledger_gives_back_what_a_fault_destroyed() {
    for (sequence, given_back, fits) in [
      (59_501_299, 31_879_035, true),
      (59_501_299, 31_879_034, false),
      (59_501_299, 0, false),
      (59_501_300, 31_879_035, false),
    ] {
      let before = Link {
        sequence: sequence - 1,
        ..Link::GENESIS
      };
      assert_eq!(follows(before, &next(before, 9, 9 + given_back)), fits);
    }
  }

  #[test]
  fn coins_appear_only_when_inflation_runs() {
    let mut ledger = next(Link::GENESIS, 0, 0);
    ledger.total_coins += 1;
    assert!(!follows(Link::GENESIS, &ledger));
  }

  #[test]
  fn inflation_pays_out_new_coins_and_the_pool_keeps_the_rest() {
    let paid = NEW_COINS - 5;
    for (protocol, total_coins, fee_pool, fits) in [
      (7, COINS + paid, 105, true),
      (7, COINS + NEW_COINS, 105, false),
      (8, COINS + NEW_COINS, 105, true),
      (8, COINS + paid, 105, false),
      (8, COINS + NEW_COINS, 106, false),
    ] {
      let before = Link {
        protocol,
        ..Link::GENESIS
      };
      let run = LedgerFacts {
        inflation: Some(paid),
        total_coins,
        protocol: 8,
        ..next(before, 100, fee_pool)
      };
      assert_eq!(follows(before, &run), fits, "{protocol} {total_coins}");
    }
  }

  #[test]
  fn nothing_is_compared_after_a_gap() {
    let mut ledger = next(Link::GENESIS, 0, 77);
    ledger.sequence = 9;
    assert!(follows(Link::GENESIS, &ledger));
  }
}
