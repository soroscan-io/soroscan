use std::collections::BTreeMap;

/// Where a ledger that closed around some time may be, from the ones whose
/// time is known. Later ledgers never closed earlier.
#[derive(Debug, Default)]
pub struct Moments {
  /// Seconds since 1970, by the ledger.
  known: BTreeMap<u32, i64>,
}

/// So many good guesses, and then halves, which always come to an end.
const GUESSES: u32 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
  /// The time of this ledger has to be known first.
  Ask(u32),
  Found {
    ledger: u32,
    closed_at: i64,
  },
  /// No known ledger is before that time, or none is after it.
  Outside,
}

impl Moments {
  pub fn learn(&mut self, ledger: u32, closed_at: i64) {
    self.known.insert(ledger, closed_at);
  }

  /// The next step to the last ledger that closed before `time`. Each ledger
  /// that is asked for lies between two known ones, so the gap gets smaller.
  pub fn last_before(&self, time: i64, step: u32) -> Step {
    let mut early = self
      .known
      .iter()
      .filter(|(_, closed_at)| **closed_at < time);
    let late = self.known.iter().find(|(_, closed_at)| **closed_at >= time);
    let (Some((low, early)), Some((high, late))) = (early.next_back(), late) else {
      return Step::Outside;
    };
    let gap = high.saturating_sub(*low);
    if gap <= 1 {
      return Step::Found {
        ledger: *low,
        closed_at: *early,
      };
    }
    let part = if step < GUESSES {
      let past = time.saturating_sub(*early);
      let part = i64::from(gap).checked_mul(past);
      part.and_then(|part| part.checked_div(late.saturating_sub(*early)))
    } else {
      i64::from(gap).checked_div(2)
    };
    let part = part.and_then(|part| u32::try_from(part).ok()).unwrap_or(1);
    Step::Ask(low.saturating_add(part.clamp(1, gap.saturating_sub(1))))
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  proptest! {
    #[test]
    fn finds_the_last_ledger_before_any_time(
      pauses in prop::collection::vec(0_i64..40, 2..300),
      at in any::<prop::sample::Index>(),
    ) {
      let times: Vec<i64> = pauses.iter().scan(1000, |time, pause| {
        *time += pause;
        Some(*time)
      }).collect();
      let last = times.len() - 1;
      let mut moments = Moments::default();
      moments.learn(0, times[0]);
      moments.learn(u32::try_from(last).unwrap(), times[last]);
      let time = times[0] + 1 + i64::try_from(at.index(2000)).unwrap();
      let wanted = times.iter().rposition(|closed_at| *closed_at < time).unwrap();
      let mut found = None;
      for step in 0..40 {
        match moments.last_before(time, step) {
          Step::Ask(ledger) => {
            moments.learn(ledger, times[usize::try_from(ledger).unwrap()]);
          }
          Step::Found { ledger, closed_at } => {
            found = Some((usize::try_from(ledger).unwrap(), closed_at));
            break;
          }
          Step::Outside => {
            prop_assert!(wanted == last);
            return Ok(());
          }
        }
      }
      prop_assert_eq!(found, Some((wanted, times[wanted])));
    }
  }
}
