use std::hash::Hash;

use foldhash::HashMap;

use crate::history::coder::Coder;
use crate::history::number_list::{NumberList, exactly};

const CLASS_WIDTH: u32 = 5;
/// Models that `Ranking::code` needs for one use.
pub const RANK_MODELS: usize = 1 << CLASS_WIDTH;

// a value that is used less often costs more in the table than it saves
const LEAST_USES: u32 = 2;

/// Values that a column uses often, in classes of how often: class k holds
/// those used 2^k times or more. Naming the class costs little and the place
/// inside it less than a full id, the more so the more often a value is used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ranking<T: Eq + Hash, V = Box<[T]>> {
  // class 0 stays empty and stands for values without a rank
  classes: Vec<V>,
  ranks: HashMap<T, Rank>,
}

/// How the values of a class lie in memory. An open index has the tables of
/// all its segments there.
pub trait Values<T> {
  fn new(values: impl Iterator<Item = T>) -> Self;

  fn count(&self) -> usize;

  fn value(&self, index: usize) -> Option<T>;
}

impl<T: Copy> Values<T> for Box<[T]> {
  fn new(values: impl Iterator<Item = T>) -> Self {
    exactly(&Vec::from_iter(values))
  }

  fn count(&self) -> usize {
    self.len()
  }

  fn value(&self, index: usize) -> Option<T> {
    self.get(index).copied()
  }
}

impl Values<u32> for NumberList {
  fn new(values: impl Iterator<Item = u32>) -> Self {
    values.collect()
  }

  fn count(&self) -> usize {
    self.count()
  }

  fn value(&self, index: usize) -> Option<u32> {
    u32::try_from(self.get(index)?).ok()
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rank {
  class: u32,
  index: u32,
}

const UNRANKED: Rank = Rank { class: 0, index: 0 };

impl<T: Copy + Eq + Hash + Ord, V: Values<T>> Ranking<T, V> {
  pub fn new(uses: impl IntoIterator<Item = (T, u32)>) -> Self {
    let mut classes: Vec<Vec<T>> = vec![Vec::new(); RANK_MODELS];
    for (value, count) in uses {
      let class = usize::try_from(count.max(1).ilog2()).unwrap_or(0);
      if count >= LEAST_USES
        && let Some(class) = classes.get_mut(class)
      {
        class.push(value);
      }
    }
    for class in &mut classes {
      class.sort_unstable();
    }
    let mut ranks = HashMap::default();
    for (class, values) in (0..).zip(&classes) {
      ranks.extend(
        (0..)
          .zip(values)
          .map(|(index, value)| (*value, Rank { class, index })),
      );
    }
    let classes = classes.into_iter().map(|values| V::new(values.into_iter()));
    Self {
      classes: classes.collect(),
      ranks,
    }
  }

  /// Codes a value by its rank; None says that it has none and follows in
  /// another way.
  pub fn code(&self, coder: &mut impl Coder, models: usize, value: Option<&T>) -> Option<T> {
    let rank = value
      .and_then(|value| self.ranks.get(value))
      .copied()
      .unwrap_or(UNRANKED);
    let class = coder.symbol(models, CLASS_WIDTH, rank.class);
    let values = self.classes.get(usize::try_from(class).ok()?)?;
    if class == UNRANKED.class {
      return None;
    }
    let index = coder.below(u32::try_from(values.count()).ok()?, rank.index);
    values.value(usize::try_from(index).ok()?)
  }

  /// Codes the table itself, with `item` for one value and the one before it.
  /// Uses `NUMBER_MODELS`.
  pub fn code_table<C: Coder>(
    &self,
    coder: &mut C,
    models: usize,
    mut item: impl FnMut(&mut C, Option<&T>, Option<&T>) -> Option<T>,
  ) -> Option<Self> {
    let mut classes = Vec::with_capacity(RANK_MODELS);
    for class in 0..RANK_MODELS {
      let given = self.classes.get(class);
      let count = u64::try_from(given.map_or(0, V::count)).ok()?;
      let count = usize::try_from(coder.number(models, count)).ok()?;
      let mut last = None;
      let values = V::new((0..count).map_while(|index| {
        let given = given.and_then(|given| given.value(index));
        last = item(coder, last.as_ref(), given.as_ref());
        last
      }));
      if values.count() < count {
        return None;
      }
      classes.push(values);
    }
    Some(Self {
      classes,
      ranks: HashMap::default(),
    })
  }

  pub fn empty() -> Self {
    Self {
      classes: Vec::new(),
      ranks: HashMap::default(),
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::coder::{Decoder, Encoder, NUMBER_MODELS, Odds};
  use proptest::prelude::*;
  use std::collections::BTreeMap;

  fn code<V: Values<u32>>(
    coder: &mut impl Coder,
    ranking: &Ranking<u32, V>,
    values: &[u32],
  ) -> Vec<Option<u32>> {
    let value = |value: &u32| ranking.code(coder, 0, Some(value));
    values.iter().map(value).collect()
  }

  fn code_table<C: Coder, V: Values<u32>>(
    coder: &mut C,
    ranking: &Ranking<u32, V>,
  ) -> Option<Ranking<u32, V>> {
    ranking.code_table(coder, 0, |coder, _, value| {
      u32::try_from(coder.raw(32, u64::from(value.copied().unwrap_or(0)))).ok()
    })
  }

  // the bytes of the table and of the values, and what is read from them
  fn there_and_back<V: Values<u32>>(
    uses: &BTreeMap<u32, u32>,
    values: &[u32],
  ) -> ([Vec<u8>; 2], Vec<Option<u32>>) {
    let ranking: Ranking<u32, V> = Ranking::new(uses.clone());
    let odds = Odds::even(NUMBER_MODELS);
    let mut table = Encoder::new(&odds);
    code_table(&mut table, &ranking);
    let mut encoder = Encoder::new(&odds);
    code(&mut encoder, &ranking, values);

    let bytes = [table.finish(), encoder.finish()];
    let blank: Ranking<u32, V> = Ranking::empty();
    let read = code_table(&mut Decoder::new(&odds, &bytes[0]), &blank).unwrap();
    let mut decoder = Decoder::new(&odds, &bytes[1]);
    let found = code(&mut decoder, &read, &vec![0; values.len()]);
    (bytes, found)
  }

  #[test]
  fn a_table_with_a_value_that_cannot_be_is_refused() {
    let ranking: Ranking<u32> = Ranking::new((0..9).map(|value| (value, 5)));
    let odds = Odds::even(NUMBER_MODELS);
    let read = |end: u32| {
      let below = |value: Option<&u32>| value.copied().filter(|value| *value < end);
      ranking.code_table(&mut Encoder::new(&odds), 0, |_, _, value| below(value))
    };
    assert!(read(9).is_some());
    assert!(read(8).is_none());
  }

  proptest! {
    #[test]
    fn values_with_a_rank_come_back(
      uses in prop::collection::btree_map(0u32..2000, 1u32..100_000, 0..900),
      values in prop::collection::vec(0u32..2000, 0..200),
    ) {
      let (bytes, found) = there_and_back::<Box<[u32]>>(&uses, &values);
      let ranked = |value: &u32| uses.get(value).is_some_and(|count| *count >= LEAST_USES);
      let wanted: Vec<_> = values.iter().map(|value| ranked(value).then_some(*value)).collect();
      prop_assert_eq!(&found, &wanted);
      prop_assert_eq!(there_and_back::<NumberList>(&uses, &values), (bytes, wanted));
    }
  }
}
