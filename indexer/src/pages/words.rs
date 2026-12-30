//! Texts and numbers the way the site writes them.
//!
//! An amount is text or a whole number of its smallest part at every step, so
//! no digit of it is ever rounded away unseen.

use jiff::Timestamp;

const ONE: u128 = 10_000_000; // the smallest parts of one unit
const DIGITS: usize = 7;
const MAX_FRACTION: usize = 5;

/// Text of a stranger, cleaned and cut. What hides text or turns it around is
/// replaced, so that it shows where something was.
pub fn plain(text: &str, longest: usize) -> String {
  let clean: String = text
    .chars()
    .map(|letter| {
      if is_hostile(letter) {
        '\u{fffd}'
      } else {
        letter
      }
    })
    .collect();
  let is_blank = |letter: char| letter.is_whitespace() || letter == '\u{feff}';
  let words: Vec<&str> = clean
    .split(is_blank)
    .filter(|word| !word.is_empty())
    .collect();
  cut(&words.join(" "), longest)
}

fn cut(text: &str, longest: usize) -> String {
  match text.char_indices().nth(longest) {
    Some((end, _)) => format!("{}...", text.get(..end).unwrap_or_default()),
    None => text.to_owned(),
  }
}

fn is_hostile(letter: char) -> bool {
  matches!(
    letter,
    '\0'..='\u{8}'
      | '\u{b}'
      | '\u{c}'
      | '\u{e}'..='\u{1f}'
      | '\u{7f}'..='\u{9f}'
      | '\u{200e}'
      | '\u{200f}'
      | '\u{202a}'..='\u{202e}'
      | '\u{2066}'..='\u{2069}'
  )
}

/// The two ends of an id, each with so many characters. A short one stays whole.
pub fn short(id: &str, visible: usize) -> String {
  let longest = visible.saturating_mul(2).saturating_add("...".len());
  if id.len() <= longest {
    return id.to_owned();
  }
  let start = id.get(..visible).unwrap_or(id);
  let end = id.len().saturating_sub(visible);
  format!("{start}...{}", id.get(end..).unwrap_or_default())
}

pub fn grouped(number: impl ToString) -> String {
  let digits = number.to_string();
  let mut out = String::new();
  for (place, digit) in digits.char_indices() {
    let left = digits.len().saturating_sub(place);
    if place > 0 && left.is_multiple_of(3) {
      out.push(',');
    }
    out.push(digit);
  }
  out
}

pub fn count(number: impl ToString, noun: &str) -> String {
  let number = grouped(number);
  let ending = if number == "1" { "" } else { "s" };
  format!("{number} {noun}{ending}")
}

// the whole part and the fraction of an unsigned decimal
fn parts(amount: &str) -> Option<(&str, &str)> {
  let is_number = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
  let (whole, fraction) = amount.split_once('.').unwrap_or((amount, "0"));
  (is_number(whole) && is_number(fraction)).then_some((whole, fraction))
}

fn joined(whole: &str, fraction: &str) -> String {
  let whole = grouped(whole);
  match fraction.trim_end_matches('0') {
    "" => whole,
    fraction => format!("{whole}.{fraction}"),
  }
}

/// An amount with at most five digits after the point, but never so few that
/// something looks like nothing. None for what is no amount.
pub fn exact(amount: &str) -> Option<String> {
  let (whole, fraction) = parts(amount)?;
  let first = fraction.find(|digit| digit != '0').unwrap_or(0);
  let shown = if whole == "0" && first >= MAX_FRACTION {
    first.saturating_add(2)
  } else {
    MAX_FRACTION
  };
  Some(joined(whole, fraction.get(..shown).unwrap_or(fraction)))
}

/// An amount as a number of its smallest parts.
pub fn parts_of(amount: &str) -> Option<u128> {
  let (whole, fraction) = parts(amount)?;
  let is_precise = fraction.len() <= DIGITS;
  is_precise.then(|| format!("{whole}{fraction:0<DIGITS$}").parse().ok())?
}

/// Short enough to read at a glance: whole units from a thousand on, cents
/// below that, and every digit of what is smaller than one.
pub fn glance(amount: u128) -> String {
  let step = if amount < ONE {
    1
  } else if amount < ONE.saturating_mul(1000) {
    ONE / 100
  } else {
    ONE
  };
  let rest = amount.checked_rem(step).unwrap_or(0);
  let digits = format!("{:0>8}", amount.saturating_sub(rest));
  let (whole, fraction) = digits.split_at(digits.len().saturating_sub(DIGITS));
  joined(whole, fraction)
}

const NAMES: [&str; 3] = ["million", "billion", "trillion"];

/// A large amount in words, like 286.5 million.
pub fn large(amount: u128) -> String {
  let mut unit = ONE.saturating_mul(1_000_000);
  if amount < unit {
    return glance(amount);
  }
  let whole = amount.saturating_sub(amount % ONE);
  let mut names = NAMES.iter().peekable();
  loop {
    let rounded = whole.saturating_add(unit / 20);
    let tenths = rounded.checked_div(unit / 10).unwrap_or(0);
    let name = names.next().unwrap_or(&"trillion");
    if tenths < 10_000 || names.peek().is_none() {
      return match tenths % 10 {
        0 => format!("{} {name}", grouped(tenths / 10)),
        tenth => format!("{}.{tenth} {name}", grouped(tenths / 10)),
      };
    }
    unit = unit.saturating_mul(1000);
  }
}

/// A moment to the minute. Whoever reads it can be anywhere, so it says its zone.
pub fn moment(at: Timestamp) -> String {
  at.strftime("%b %-d, %Y, %H:%M UTC").to_string()
}

pub fn day(at: Timestamp) -> String {
  at.strftime("%b %-d, %Y").to_string()
}

/// For what began long ago, where the day says little.
pub fn month(at: Timestamp) -> String {
  at.strftime("%b %Y").to_string()
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::examples::cases;
  use proptest::prelude::*;

  #[test]
  fn writes_amounts_as_the_site_does() {
    let cases = cases();
    let amounts = cases["amounts"].as_array().unwrap();
    assert!(!amounts.is_empty());
    for case in amounts {
      let amount = case["amount"].as_str().unwrap();
      let stroops = parts_of(amount).unwrap();
      assert_eq!(exact(amount).unwrap(), case["exact"], "{amount}");
      assert_eq!(glance(stroops), case["short"], "{amount}");
      assert_eq!(large(stroops), case["large"], "{amount}");
    }
  }

  #[test]
  fn what_is_no_amount_has_no_number() {
    for amount in ["", "-1", "1.", ".5", "1e9", "NaN", " 1", "1,000", "0x1"] {
      assert_eq!(exact(amount), None, "{amount}");
      assert_eq!(parts_of(amount), None, "{amount}");
    }
    assert_eq!(parts_of("0.12345678"), None);
    assert_eq!(parts_of(&"9".repeat(60)), None);
  }

  #[test]
  fn cleans_and_cuts_what_strangers_write() {
    for (text, longest, wanted) in [
      ("  two\n\t words ", 60, "two words"),
      ("\u{202e}evil\u{0}", 60, "\u{fffd}evil\u{fffd}"),
      ("\u{feff}\u{a0}a\u{2003}b", 60, "a b"),
      ("12345", 5, "12345"),
      ("123456", 5, "12345..."),
      ("\u{1f600}\u{1f600}\u{1f600}", 2, "\u{1f600}\u{1f600}..."),
      ("", 5, ""),
    ] {
      assert_eq!(plain(text, longest), wanted, "{text:?}");
    }
  }

  #[test]
  fn tells_moments_in_one_zone() {
    let at: Timestamp = "2026-03-05T04:07:59Z".parse().unwrap();
    assert_eq!(moment(at), "Mar 5, 2026, 04:07 UTC");
    assert_eq!(month(at), "Mar 2026");
  }

  proptest! {
    #[test]
    fn no_amount_grows_or_breaks(amount in any::<u64>()) {
      let amount = u128::from(amount);
      let digits = format!("{amount:0>8}");
      let (whole, fraction) = digits.split_at(digits.len().saturating_sub(DIGITS));
      let decimal = format!("{whole}.{fraction}");
      prop_assert_eq!(parts_of(&decimal), Some(amount));
      for text in [exact(&decimal).unwrap(), glance(amount)] {
        let shown = parts_of(&text.replace(',', "")).unwrap();
        prop_assert!(shown <= amount, "{} is more than {}", text, decimal);
        prop_assert!(shown > 0 || amount == 0);
      }
    }

    #[test]
    fn plain_text_is_short_and_harmless(text in any::<String>(), longest in 0usize..80) {
      let shown = plain(&text, longest);
      prop_assert!(shown.chars().count() <= longest.saturating_add(3));
      prop_assert!(!shown.chars().any(|letter| is_hostile(letter) || letter == '\n'));
    }
  }
}
