use std::collections::BTreeMap;

use foldhash::HashMap;

use crate::history::sums::{Tally, Total};

/// What an account, contract or pool received and sent of one token.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FlowSums {
  pub received: Tally,
  pub sent: Tally,
  /// Only of accounts, and in XLM: the transactions they paid for, failed ones
  /// too, and charged minus refunded.
  pub fees: Tally,
}

impl FlowSums {
  pub fn merge(&mut self, other: &Self) {
    self.received.merge(other.received);
    self.sent.merge(other.sent);
    self.fees.merge(other.fees);
  }

  /// By how much a balance changed by all of it.
  pub fn change(&self) -> Total {
    let mut change = self.received.total;
    change.merge(self.sent.total.negated());
    change.merge(self.fees.total.negated());
    change
  }
}

/// Flow sums in a quarter of the room, because millions of them wait in memory.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Flow(Form);

// always the small one when the sums fit, so equal sums are equal here too
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Form {
  Small { counts: [u32; 3], totals: [i64; 3] },
  Large(Box<FlowSums>),
}

impl From<FlowSums> for Flow {
  fn from(sums: FlowSums) -> Self {
    Self(small(&sums).unwrap_or_else(|| Form::Large(Box::new(sums))))
  }
}

impl Default for Flow {
  fn default() -> Self {
    FlowSums::default().into()
  }
}

fn small(sums: &FlowSums) -> Option<Form> {
  let mut counts = [0; 3];
  let mut totals = [0; 3];
  let tallies = [sums.received, sums.sent, sums.fees];
  for ((tally, count), total) in tallies.iter().zip(&mut counts).zip(&mut totals) {
    *count = u32::try_from(tally.count).ok()?;
    *total = i64::try_from(tally.total.fitting()?).ok()?;
  }
  Some(Form::Small { counts, totals })
}

impl Flow {
  pub fn sums(&self) -> FlowSums {
    let (counts, totals) = match &self.0 {
      Form::Small { counts, totals } => (*counts, *totals),
      Form::Large(sums) => return **sums,
    };
    let [received, sent, fees] = counts;
    let [received_total, sent_total, fees_total] = totals;
    let tally = |count: u32, total: i64| Tally {
      count: count.into(),
      total: Total::from(i128::from(total)),
    };
    FlowSums {
      received: tally(received, received_total),
      sent: tally(sent, sent_total),
      fees: tally(fees, fees_total),
    }
  }

  pub fn update(&mut self, update: impl FnOnce(&mut FlowSums)) {
    let mut sums = self.sums();
    update(&mut sums);
    *self = sums.into();
  }

  pub fn merge(&mut self, other: &Self) {
    self.update(|sums| sums.merge(&other.sums()));
  }
}

/// An address and a token, by the numbers they have in a chunk.
pub type Numbers = (u32, u32);

/// The flows of a chunk by day. Only the day that is counted has a map, because
/// a day that is over fits into half the room.
#[derive(Default)]
pub struct FlowDays {
  day: u32,
  open: HashMap<Numbers, Flow>,
  closed: BTreeMap<u32, Vec<(Numbers, Flow)>>,
}

impl FlowDays {
  /// The flows of a day, to add more to them.
  pub fn day(&mut self, day: u32) -> &mut HashMap<Numbers, Flow> {
    if self.day != day {
      self.close();
      let known = self.closed.remove(&day).unwrap_or_default();
      self.open = known.into_iter().collect();
      self.day = day;
    }
    &mut self.open
  }

  fn close(&mut self) {
    let flows = std::mem::take(&mut self.open);
    if !flows.is_empty() {
      self.closed.insert(self.day, flows.into_iter().collect());
    }
  }

  pub fn into_days(mut self) -> BTreeMap<u32, Vec<(Numbers, Flow)>> {
    self.close();
    self.closed
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::sample::flow_sums;
  use proptest::prelude::*;

  fn small_sums() -> impl Strategy<Value = FlowSums> {
    prop::array::uniform3((0u64..4, any::<i64>())).prop_map(|tallies| {
      let [received, sent, fees] = tallies.map(|(count, total)| Tally {
        count,
        total: Total::from(i128::from(total)),
      });
      FlowSums {
        received,
        sent,
        fees,
      }
    })
  }

  fn any_sums() -> impl Strategy<Value = FlowSums> {
    prop_oneof![3 => small_sums(), 1 => flow_sums()]
  }

  proptest! {
    #[test]
    fn sums_come_back_from_the_small_form(sums in any_sums()) {
      prop_assert_eq!(Flow::from(sums).sums(), sums);
    }

    // equal sums must also look equal when they came about in another way
    #[test]
    fn flows_add_up_like_plain_sums(parts in prop::collection::vec(any_sums(), 0..6)) {
      let mut flow = Flow::default();
      let mut plain = FlowSums::default();
      for part in &parts {
        flow.merge(&Flow::from(*part));
        plain.merge(part);
      }
      prop_assert_eq!(flow, Flow::from(plain));
    }

    #[test]
    fn days_in_any_order_keep_all_flows(
      steps in prop::collection::vec((0u32..4, (0u32..5, 0u32..3), any_sums()), 0..80)
    ) {
      let mut days = FlowDays::default();
      let mut plain: BTreeMap<(u32, Numbers), FlowSums> = BTreeMap::new();
      for (day, numbers, sums) in steps {
        days.day(day).entry(numbers).or_default().merge(&sums.into());
        plain.entry((day, numbers)).or_default().merge(&sums);
      }
      let days = days.into_days().into_iter();
      let found = days.flat_map(|(day, flows)| {
        flows.into_iter().map(move |(numbers, flow)| ((day, numbers), flow.sums()))
      });
      let found: Vec<_> = found.collect();
      prop_assert_eq!(found.len(), plain.len());
      prop_assert_eq!(found.into_iter().collect::<BTreeMap<_, _>>(), plain);
    }
  }
}
