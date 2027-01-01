use std::fmt;

use jiff::Timestamp;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// An amount in the smallest unit of its token, never below zero. It is
/// written as text, because readers of numbers lose digits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Amount(i128);

impl Amount {
  /// None below zero.
  pub fn new(amount: i128) -> Option<Self> {
    (amount >= 0).then_some(Self(amount))
  }

  pub fn get(self) -> i128 {
    self.0
  }
}

impl fmt::Display for Amount {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    self.0.fmt(formatter)
  }
}

impl Serialize for Amount {
  fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(self)
  }
}

impl<'de> Deserialize<'de> for Amount {
  fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
    let text = String::deserialize(deserializer)?;
    let amount = text.parse().ok().and_then(Self::new);
    amount.ok_or_else(|| serde::de::Error::custom("not an amount"))
  }
}

/// A place where a vault keeps some of its money.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Part {
  pub contract: String,
  /// In the words of the vault, which anybody can choose.
  pub name: String,
  pub amount: Amount,
  pub paused: bool,
  /// The pool or vault where it says that it brings the money.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub lent_to: Option<String>,
  /// Whether more than its own word speaks for the amount: it stands in the
  /// public list. To run known code is not enough, because whoever made it can
  /// write its entries first and take on that code afterwards.
  #[serde(default)]
  pub is_known: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Vault {
  /// None when the contract does not say in what it counts.
  pub asset: Option<String>,
  pub total: Amount,
  pub shares: Amount,
  pub share_decimals: Option<u32>,
  pub strategy: Option<String>,
  pub parts: Vec<Part>,
  /// What lies in none of the parts; None for a vault without parts.
  pub idle: Option<Amount>,
  /// None when nobody can say it, which is not the same as nothing.
  #[serde(flatten)]
  pub owed: Option<Owed>,
}

/// What the traders of a market would take out of the vault behind it if all
/// closed their bets, as of the last price that the market was given. Below
/// zero when they would pay.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Owed {
  #[serde(rename = "owed_to_traders", with = "signed")]
  pub amount: i128,
  /// The ledger of that price.
  #[serde(rename = "owed_ledger")]
  pub ledger: u32,
  #[serde(rename = "owed_at")]
  pub at: Timestamp,
}

mod signed {
  use serde::{Deserialize, Deserializer, Serializer};

  pub fn serialize<S: Serializer>(amount: &i128, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(amount)
  }

  pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i128, D::Error> {
    let text = String::deserialize(deserializer)?;
    text.parse().map_err(serde::de::Error::custom)
  }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reserve {
  pub asset: String,
  /// With what is lent out of it.
  pub supplied: Amount,
  pub borrowed: Amount,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lending {
  pub reserves: Vec<Reserve>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Held {
  pub asset: String,
  pub amount: Amount,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pool {
  pub tokens: Vec<Held>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Market {
  pub asset: String,
  pub vault: String,
  pub long: Amount,
  pub short: Amount,
  pub long_margin: Amount,
  pub short_margin: Amount,
  pub status: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Holdings {
  Vault(Vault),
  Lending(Lending),
  Pool(Pool),
  Market(Market),
}

impl Holdings {
  /// The contracts of the tokens that lie there.
  pub fn assets(&self) -> Vec<&String> {
    match self {
      Self::Vault(vault) => vault.asset.iter().collect(),
      Self::Lending(lending) => {
        let reserves = lending.reserves.iter();
        reserves.map(|reserve| &reserve.asset).collect()
      }
      Self::Pool(pool) => pool.tokens.iter().map(|held| &held.asset).collect(),
      Self::Market(market) => vec![&market.asset],
    }
  }

  pub fn kind(&self) -> &'static str {
    match self {
      Self::Vault(_) => "vault",
      Self::Lending(_) => "lending",
      Self::Pool(_) => "pool",
      Self::Market(_) => "market",
    }
  }
}

/// What a contract held at one moment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Figures {
  pub contract: [u8; 32],
  pub taken_at: Timestamp,
  pub ledger: u32,
  /// Read from the changes of a ledger, and not told by the contract itself.
  pub from_ledger: bool,
  /// Whether it ran code that somebody else vouches for. Any other code can
  /// say anything.
  pub is_proven: bool,
  pub holdings: Holdings,
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn an_amount_keeps_every_digit_and_is_never_below_zero() {
    let most = Amount::new(i128::MAX).unwrap();
    let text = json!("170141183460469231731687303715884105727");
    assert_eq!(serde_json::to_value(most).unwrap(), text);
    assert_eq!(serde_json::from_value::<Amount>(text).unwrap(), most);
    assert_eq!(Amount::new(-1), None);
    for wrong in [json!("-1"), json!(1), json!("1.5"), json!("")] {
      assert!(serde_json::from_value::<Amount>(wrong).is_err());
    }
  }

  #[test]
  fn holdings_stand_below_the_name_of_their_kind() {
    let amount = |amount| Amount::new(amount).unwrap();
    let pool = Holdings::Pool(Pool {
      tokens: vec![Held {
        asset: "CA".to_owned(),
        amount: amount(7),
      }],
    });
    let written = serde_json::to_value(&pool).unwrap();
    assert_eq!(
      written,
      json!({"pool": {"tokens": [{"asset": "CA", "amount": "7"}]}})
    );
    assert!(written.get(pool.kind()).is_some());
    assert_eq!(serde_json::from_value::<Holdings>(written).unwrap(), pool);
  }
}
