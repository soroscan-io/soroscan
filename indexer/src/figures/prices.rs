//! What tokens cost in digital dollars on the exchange of the network.
//!
//! Anybody can make a token and trade it with themselves. So only tokens that
//! are well known, or whose issuer stands in the public list, get a price, and
//! only when enough of them is traded.

mod exchange;
mod keep;
mod rule;
mod store;

pub use exchange::Exchange;
pub use keep::Keeper;
pub(super) use keep::day_of;
pub use rule::Price;
pub use store::{Prices, between};

/// A token as the exchange knows it. The own one of the network has no issuer.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Asset {
  pub code: String,
  pub issuer: Option<String>,
}

impl Asset {
  fn new(code: &str, issuer: &str) -> Self {
    Self {
      code: code.to_owned(),
      issuer: Some(issuer.to_owned()),
    }
  }

  fn native() -> Self {
    Self {
      code: "XLM".to_owned(),
      issuer: None,
    }
  }

  fn usdc() -> Self {
    Self::new(
      "USDC",
      "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    )
  }
}
