use std::fmt;
use std::str::FromStr;

use crate::history::model::{Address, Token};

/// Where a transfer stands: no two of them have the same moment. The event is
/// counted inside its operation, because money can come to a contract and leave
/// it in the same one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Moment {
  pub ledger: u32,
  pub place: u32,
  pub operation: u32,
  pub event: u32,
}

impl Moment {
  pub const START: Self = Self::before(0);
  pub const END: Self = Self {
    ledger: u32::MAX,
    place: u32::MAX,
    operation: u32::MAX,
    event: u32::MAX,
  };

  /// The moment before everything in a ledger.
  pub const fn before(ledger: u32) -> Self {
    Self {
      ledger,
      place: 0,
      operation: 0,
      event: 0,
    }
  }

  /// Whether both are in the same transaction.
  pub fn is_with(&self, other: &Self) -> bool {
    (self.ledger, self.place) == (other.ledger, other.place)
  }

  pub fn is_in_operation(&self, other: &Self) -> bool {
    self.is_with(other) && self.operation == other.operation
  }
}

impl fmt::Display for Moment {
  fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
    let Self {
      ledger,
      place,
      operation,
      event,
    } = self;
    write!(out, "{ledger}-{place}-{operation}-{event}")
  }
}

impl FromStr for Moment {
  type Err = ();

  fn from_str(text: &str) -> Result<Self, ()> {
    let mut numbers = text.split('-').map(|part| part.parse::<u32>());
    let mut next = || numbers.next().and_then(Result::ok).ok_or(());
    let moment = Self {
      ledger: next()?,
      place: next()?,
      operation: next()?,
      event: next()?,
    };
    // a plus sign or leading zeros would give one moment many names
    if moment.to_string() == text {
      Ok(moment)
    } else {
      Err(())
    }
  }
}

macro_rules! ways {
  ($($way:ident = $code:literal, $name:literal;)+) => {
    /// How the money moved. The numbers are stored in files.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
    pub enum Way {
      $($way,)+
    }

    impl Way {
      pub const ALL: &[Self] = &[$(Self::$way,)+];

      pub fn code(self) -> u8 {
        match self {
          $(Self::$way => $code,)+
        }
      }

      pub fn from_code(code: u8) -> Option<Self> {
        match code {
          $($code => Some(Self::$way),)+
          _ => None,
        }
      }

      pub fn name(self) -> &'static str {
        match self {
          $(Self::$way => $name,)+
        }
      }
    }
  };
}

ways! {
  Payment = 0, "payment";
  PathPayment = 1, "path_payment";
  CreateAccount = 2, "create_account";
  AccountMerge = 3, "account_merge";
  Claim = 4, "claim_claimable_balance";
  Pool = 5, "liquidity_pool";
  Contract = 6, "contract";
  Issued = 7, "issued";
  Destroyed = 8, "destroyed";
  Other = 9, "other";
  Trade = 10, "trade";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Money {
  pub token: Token,
  pub amount: i128,
}

/// Money that went from one to another, or that one traded himself. A side is None when it is nobody: the
/// token itself when it is issued or destroyed, or a claimable balance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Transfer {
  pub moment: Moment,
  pub way: Way,
  pub from: Option<Address>,
  pub to: Option<Address>,
  pub sent: Money,
  /// Another sum than the one sent only if it was traded on the way.
  pub received: Money,
}

#[cfg(test)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  #[test]
  fn every_way_has_a_code_of_its_own() {
    for (place, way) in Way::ALL.iter().enumerate() {
      assert_eq!(usize::from(way.code()), place);
      assert_eq!(Way::from_code(way.code()), Some(*way));
    }
    assert_eq!(Way::from_code(11), None);
  }

  #[test]
  fn a_moment_has_one_name() {
    for wrong in [
      "",
      "1",
      "1-2-3",
      "1-2-3-4-5",
      "+1-2-3-4",
      "01-2-3-4",
      "1-2-3-",
      "a-1-1-1",
    ] {
      assert!(wrong.parse::<Moment>().is_err(), "{wrong}");
    }
  }

  proptest! {
    #[test]
    fn the_name_of_a_moment_leads_back_to_it(numbers: [u32; 4]) {
      let [ledger, place, operation, event] = numbers;
      let moment = Moment { ledger, place, operation, event };
      prop_assert_eq!(moment.to_string().parse(), Ok(moment));
    }
  }
}
