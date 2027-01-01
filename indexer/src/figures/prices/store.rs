use std::collections::BTreeMap;

use deadpool_postgres::Pool;
use jiff::Timestamp;
use jiff::civil::Date;

use super::rule::Price;
use crate::error::{Error, Result};
use crate::figures::store::rows;
use crate::store::bytes32;

/// A price may be missing for the first minutes of a day.
const OLDEST: i64 = 1;

/// The prices of some tokens on some days.
#[derive(Debug, Default)]
pub struct Prices(BTreeMap<([u8; 32], Date), Option<Price>>);

impl Prices {
  /// The price of a token at the end of a day, or of the day before when
  /// nobody has looked yet.
  pub fn of(&self, token: [u8; 32], day: Date) -> Option<Price> {
    *self.found(token, day)?
  }

  /// False when nobody has looked for a price, which says nothing about how
  /// much a token is traded.
  pub fn is_asked(&self, token: [u8; 32], day: Date) -> bool {
    self.found(token, day).is_some()
  }

  fn found(&self, token: [u8; 32], day: Date) -> Option<&Option<Price>> {
    let mut known = self.0.range(..=(token, day)).rev();
    let ((of, on), price) = known.next()?;
    let age = day.duration_since(*on).as_hours();
    let is_recent = age <= OLDEST.saturating_mul(24);
    (*of == token && is_recent).then_some(price)
  }
}

impl FromIterator<(([u8; 32], Date), Option<Price>)> for Prices {
  fn from_iter<I: IntoIterator<Item = (([u8; 32], Date), Option<Price>)>>(prices: I) -> Self {
    Self(prices.into_iter().collect())
  }
}

pub(super) async fn save(
  pool: &Pool,
  token: [u8; 32],
  day: Date,
  taken_at: Timestamp,
  price: Option<Price>,
) -> Result<()> {
  let paid = price.map(|price| price.paid.to_string());
  let bought = price.map(|price| price.bought.to_string());
  let sql = "INSERT INTO token_prices (token, day, taken_at, paid, bought)
    VALUES ($1, $2, $3, $4::text::numeric, $5::text::numeric)
    ON CONFLICT (token, day) DO UPDATE SET
      taken_at = EXCLUDED.taken_at, paid = EXCLUDED.paid, bought = EXCLUDED.bought";
  let client = pool.get().await?;
  client
    .execute(sql, &[&token.as_slice(), &day, &taken_at, &paid, &bought])
    .await?;
  Ok(())
}

/// When each day of a token was looked at last.
pub(super) async fn looked_at(pool: &Pool, token: [u8; 32]) -> Result<BTreeMap<Date, Timestamp>> {
  let sql = "SELECT day, taken_at FROM token_prices WHERE token = $1";
  let rows = pool.get().await?.query(sql, &[&token.as_slice()]).await?;
  let read = |row: &tokio_postgres::Row| Ok((row.try_get(0)?, row.try_get(1)?));
  rows.iter().map(read).collect()
}

/// The prices of these tokens from the day before `first` until `last`.
pub async fn between(pool: &Pool, tokens: &[[u8; 32]], first: Date, last: Date) -> Result<Prices> {
  let tokens: Vec<&[u8]> = tokens.iter().map(<[u8; 32]>::as_slice).collect();
  let sql = "SELECT token, day, paid::text, bought::text FROM token_prices
    WHERE token = ANY($1) AND day >= $2::date - 1 AND day <= $3";
  let rows = rows(pool, sql, &[&tokens, &first, &last]).await?;
  let number = |text: Option<&str>| {
    let number = text.map(str::parse::<i128>).transpose();
    number.map_err(|_| Error::Unexpected("a stored price is no number".to_owned()))
  };
  let read = |row: &tokio_postgres::Row| {
    let (paid, bought) = (number(row.try_get(2)?)?, number(row.try_get(3)?)?);
    let price = paid.zip(bought);
    let price = price.map(|(paid, bought)| Price { paid, bought });
    Ok(((bytes32(row.try_get(0)?)?, row.try_get(1)?), price))
  };
  rows.iter().map(read).collect()
}
