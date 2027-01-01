use crate::figures::model::Amount;

pub const HOUR: i64 = 3600;
pub const DAY: i64 = 86_400;
const WEEK: i64 = 604_800;

/// In ten millionths of a digital dollar, within a week.
const LEAST_TRADED: i128 = 10_000_000_000;
/// An hour counts when so much was paid in it, or a few cents could make a
/// price.
const LEAST_IN_AN_HOUR: i128 = 10_000_000;
/// Whoever wants to move a price has to keep it up in half of these hours.
const HOURS: usize = 24;
/// Prices are compared as what is paid for so much.
const COMPARED: i128 = 1_000_000_000_000_000_000;
/// Less than this is too coarse to divide.
const PRECISE: i128 = 1000;

/// All trades of two tokens within an hour, in ten millionths.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Candle {
  /// The second at which the hour starts.
  pub at: i64,
  pub base: i128,
  pub counter: i128,
  /// The last price, as a share of two numbers above zero.
  pub close: (i128, i128),
}

impl Candle {
  /// The average that was paid. The last trade alone can be one of a few
  /// cents, far off from what everybody else paid.
  fn price(&self) -> (i128, i128) {
    if self.base >= PRECISE && self.counter >= PRECISE {
      return (self.counter, self.base);
    }
    self.close
  }
}

/// So much was paid for so much of a token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Price {
  pub paid: i128,
  pub bought: i128,
}

impl Price {
  pub const ONE: Self = Self { paid: 1, bought: 1 };

  /// None when it is more than fits.
  pub fn worth(self, amount: Amount) -> Option<i128> {
    share(amount.get(), self.paid, self.bought)
  }
}

/// `amount * part / whole`, rounded down.
fn share(amount: i128, part: i128, whole: i128) -> Option<i128> {
  if let Some(product) = amount.checked_mul(part) {
    return product.checked_div(whole);
  }
  let times = amount.checked_div(whole)?.checked_mul(part)?;
  let rest = amount.checked_rem(whole)?.checked_mul(part)?;
  times.checked_add(rest.checked_div(whole)?)
}

/// What a token was traded for within a week.
#[derive(Debug, Clone, Copy)]
pub struct Traded<'a> {
  pub for_usdc: &'a [Candle],
  pub for_xlm: &'a [Candle],
  /// XLM for digital dollars.
  pub xlm: &'a [Candle],
}

#[derive(Debug, Clone, Copy)]
struct Step {
  paid: i128,
  bought: i128,
}

impl Step {
  const fn counts(&self) -> bool {
    self.paid >= LEAST_IN_AN_HOUR && self.bought > 0
  }
}

/// What a token cost in the middle one of the newest hours in which it was
/// traded, from the side where it is traded in more hours. An average would
/// follow a single hour with a lot of money in it. None when so little is
/// traded that a few people alone could make its price. Candles are in order.
pub fn price_at(end: i64, traded: Traded<'_>) -> Option<Price> {
  let start = week_before(end);
  let within = |candles: &[Candle]| -> Vec<Candle> {
    let inside = candles.iter().copied();
    let inside = inside.filter(|candle| candle.at >= start && candle.at < end);
    inside.collect()
  };
  let direct = within(traded.for_usdc);
  let direct = direct.iter().map(|candle| step(candle, (1, 1)));
  let direct: Vec<Step> = direct.collect::<Option<_>>()?;
  let xlm = within(traded.xlm);
  let indirect = within(traded.for_xlm);
  let indirect = indirect
    .iter()
    .filter_map(|candle| Some(step(candle, rate_at(&xlm, candle.at)?)));
  let indirect: Vec<Step> = indirect.collect::<Option<_>>()?;
  let hours = |steps: &[Step]| steps.iter().filter(|step| step.counts()).count();
  let steps = if hours(&indirect) > hours(&direct) {
    indirect
  } else {
    direct
  };
  if sum(steps.iter().map(|step| step.paid))? < LEAST_TRADED {
    return None;
  }
  let newest = steps.iter().rev().filter(|step| step.counts()).take(HOURS);
  let price = |step: &Step| Some((share(COMPARED, step.paid, step.bought)?, *step));
  let mut newest: Vec<(i128, Step)> = newest.map(price).collect::<Option<_>>()?;
  if newest.len() < HOURS {
    return None;
  }
  newest.sort_by_key(|(price, _)| *price);
  // of the two in the middle the lower one
  let (_, middle) = newest.get(HOURS.div_euclid(2).checked_sub(1)?)?;
  Some(Price {
    paid: middle.paid,
    bought: middle.bought,
  })
}

fn sum(mut amounts: impl Iterator<Item = i128>) -> Option<i128> {
  amounts.try_fold(0, i128::checked_add)
}

/// The start of the first hour that counts for a price at `end`.
pub fn week_before(end: i64) -> i64 {
  let start = end.saturating_sub(WEEK);
  start.saturating_sub(start.rem_euclid(HOUR))
}

fn step(candle: &Candle, (part, whole): (i128, i128)) -> Option<Step> {
  let (paid, bought) = candle.price();
  Some(Step {
    paid: share(candle.counter, part, whole)?,
    bought: share(candle.counter, bought, paid)?,
  })
}

/// The last price up to a moment, or else the first one after it.
fn rate_at(candles: &[Candle], at: i64) -> Option<(i128, i128)> {
  let before = candles.iter().rev().find(|candle| candle.at <= at);
  before.or(candles.first()).map(Candle::price)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use std::ops::Range;

  use super::*;
  use proptest::prelude::*;

  const DOLLAR: i128 = 10_000_000;
  const END: i64 = 20 * DAY;

  fn candle(hours_ago: i64, base: i128, counter: i128) -> Candle {
    Candle {
      at: END - hours_ago * HOUR,
      base,
      counter,
      close: (1, 1),
    }
  }

  /// One each hour, the newest last.
  fn steady(hours: Range<i64>, base: i128, counter: i128) -> Vec<Candle> {
    let hours = hours.rev();
    hours.map(|ago| candle(ago, base, counter)).collect()
  }

  fn for_dollars(candles: &[Candle]) -> Option<Price> {
    let traded = Traded {
      for_usdc: candles,
      for_xlm: &[],
      xlm: &[],
    };
    price_at(END, traded)
  }

  fn dollars_for_a_hundred(candles: &[Candle]) -> Option<i128> {
    for_dollars(candles)?.worth(Amount::new(100).unwrap())
  }

  #[test]
  fn a_burst_makes_no_price() {
    let mut candles = steady(1..60, 100 * DOLLAR, 100 * DOLLAR);
    let len = candles.len();
    for candle in &mut candles[len - 11..] {
      (candle.base, candle.counter) = (1_000 * DOLLAR, 30_000 * DOLLAR);
    }
    assert_eq!(dollars_for_a_hundred(&candles), Some(100));
    for candle in &mut candles[len - 11..] {
      candle.counter = 10 * DOLLAR;
    }
    assert_eq!(dollars_for_a_hundred(&candles), Some(100));
  }

  #[test]
  fn a_price_that_lasts_is_told_within_a_day() {
    let mut candles = steady(14..100, 100 * DOLLAR, 100 * DOLLAR);
    candles.extend(steady(1..14, 100 * DOLLAR, 30 * DOLLAR));
    assert_eq!(dollars_for_a_hundred(&candles), Some(30));
    let len = candles.len();
    for candle in &mut candles[len - 13..] {
      candle.counter = 300 * DOLLAR;
    }
    assert_eq!(dollars_for_a_hundred(&candles), Some(300));
  }

  #[test]
  fn hours_with_a_few_cents_do_not_count() {
    let mut candles = steady(25..60, 100 * DOLLAR, 100 * DOLLAR);
    candles.extend(steady(1..25, DOLLAR, DOLLAR - 1));
    candles[40].base = DOLLAR / 50;
    assert_eq!(dollars_for_a_hundred(&candles), Some(100));
    let mut nothing = candle(0, 0, 100 * DOLLAR);
    nothing.close = (1_000 * DOLLAR, 1);
    assert!(!step(&nothing, (1, 1)).unwrap().counts());
  }

  #[test]
  fn a_token_that_is_hardly_traded_has_no_price() {
    let many = 5_000 * DOLLAR;
    assert_eq!(for_dollars(&steady(1..24, many, many)), None);
    assert!(for_dollars(&steady(1..25, many, many)).is_some());
    let little = |first| {
      let mut candles = steady(1..25, DOLLAR, DOLLAR);
      candles[0].counter = first * DOLLAR;
      for_dollars(&candles)
    };
    assert_eq!(little(976), None);
    assert!(little(977).is_some());
    assert_eq!(for_dollars(&[]), None);
  }

  #[test]
  fn only_the_week_before_counts() {
    let many = 5_000 * DOLLAR;
    assert!(for_dollars(&steady(145..169, many, many)).is_some());
    assert_eq!(for_dollars(&steady(146..170, many, many)), None);
    assert_eq!(for_dollars(&steady(0..24, many, many)), None);
  }

  #[test]
  fn the_side_that_is_traded_in_more_hours_counts() {
    // the first one of XLM is later, and counts for the hours before it too
    let xlm = [
      candle(28, 10 * DOLLAR, DOLLAR),
      candle(3, 5 * DOLLAR, DOLLAR),
    ];
    let for_xlm = steady(1..31, 100_000 * DOLLAR, 20_000 * DOLLAR);
    let price_of = |for_usdc: &[Candle]| {
      let traded = Traded {
        for_usdc,
        for_xlm: &for_xlm,
        xlm: &xlm,
      };
      let price = price_at(END, traded).unwrap();
      (price.paid, price.bought)
    };
    let steady = |hours| steady(1..hours, 2_000 * DOLLAR, 4_000 * DOLLAR);
    assert_eq!(price_of(&steady(30)), (2_000 * DOLLAR, 100_000 * DOLLAR));
    assert_eq!(price_of(&steady(31)), (4_000 * DOLLAR, 2_000 * DOLLAR));
  }

  #[test]
  fn amounts_too_small_to_divide_have_the_last_price() {
    let mut candles = steady(1..25, 1, 1_000 * DOLLAR);
    for candle in &mut candles {
      candle.close = (4, 1);
    }
    let price = for_dollars(&candles).unwrap();
    assert_eq!((price.paid, price.bought), (1_000 * DOLLAR, 250 * DOLLAR));
  }

  #[test]
  fn a_worth_that_does_not_fit_is_none() {
    let most = Amount::new(i128::MAX).unwrap();
    assert_eq!(Price::ONE.worth(most), Some(i128::MAX));
    let price = |paid, bought| Price { paid, bought };
    assert_eq!(price(3, 1).worth(most), None);
    assert_eq!(price(3, 6).worth(most), Some(i128::MAX / 2));
  }

  proptest! {
    #[test]
    fn a_share_is_the_same_either_way(amount in 0..1_i128 << 60, part in 1..1_i128 << 60, whole in 1..1_i128 << 60) {
      let whole_way = amount * part / whole;
      let split = amount / whole * part + amount % whole * part / whole;
      prop_assert_eq!(share(amount, part, whole), Some(whole_way));
      prop_assert_eq!(split, whole_way);
    }
  }
}
