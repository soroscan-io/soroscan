// as many as a word has bits, so the numbers of a group fill whole words
const GROUP: usize = 64;

/// Numbers that lie close to those beside them, as in a sorted list. It keeps
/// only the bits in which they differ, because an index has more than a
/// hundred million of them in memory.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NumberList {
  groups: Box<[Group]>,
  words: Box<[u64]>,
  count: usize,
}

/// Each number stands as its distance from the lowest one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Group {
  lowest: u64,
  first_word: u32,
  width: u32,
}

impl<N: Into<u64>> FromIterator<N> for NumberList {
  fn from_iter<I: IntoIterator<Item = N>>(numbers: I) -> Self {
    let (mut groups, mut words) = (Vec::new(), Vec::new());
    let mut count = 0usize;
    let mut numbers = numbers.into_iter().map(N::into);
    let mut group = Vec::with_capacity(GROUP);
    loop {
      group.clear();
      group.extend(numbers.by_ref().take(GROUP));
      let (Some(lowest), Some(highest)) = (group.iter().min(), group.iter().max()) else {
        break;
      };
      let distance = highest.wrapping_sub(*lowest);
      let width = u64::BITS.wrapping_sub(distance.leading_zeros());
      groups.push(Group {
        lowest: *lowest,
        first_word: u32::try_from(words.len()).unwrap_or(u32::MAX),
        width,
      });
      let distances = group.iter().map(|number| number.wrapping_sub(*lowest));
      pack(distances, width, &mut words);
      count = count.saturating_add(group.len());
    }
    Self {
      groups: exactly(&groups),
      words: exactly(&words),
      count,
    }
  }
}

fn pack(numbers: impl Iterator<Item = u64>, width: u32, words: &mut Vec<u64>) {
  let (mut waiting, mut bits) = (0u128, 0u32);
  for number in numbers {
    waiting |= u128::from(number) << bits;
    bits = bits.wrapping_add(width);
    if bits >= u64::BITS {
      words.push(low_word(waiting));
      waiting >>= u64::BITS;
      bits = bits.wrapping_sub(u64::BITS);
    }
  }
  if bits > 0 {
    words.push(low_word(waiting));
  }
}

/// A copy without room behind it. A list that shrinks can stay where it is and
/// keep that room.
pub fn exactly<T: Copy>(items: &[T]) -> Box<[T]> {
  Box::from(items)
}

impl NumberList {
  pub fn count(&self) -> usize {
    self.count
  }

  pub fn get(&self, index: usize) -> Option<u64> {
    if index >= self.count {
      return None;
    }
    let group = self.groups.get(index / GROUP)?;
    let width = usize::try_from(group.width).ok()?;
    let bit = width.checked_mul(index % GROUP)?;
    let word = usize::try_from(group.first_word).ok()?;
    let words = self.words.get(word.checked_add(bit / GROUP)?..)?;
    let words = words.iter().take(2).rev();
    let bits = words.fold(0u128, |bits, word| (bits << u64::BITS) | u128::from(*word));
    let all_ones = (1u128 << width).wrapping_sub(1);
    let distance = (bits >> (bit % GROUP)) & all_ones;
    group.lowest.checked_add(low_word(distance))
  }

  /// How many of them are below a limit, when the list is sorted.
  pub fn below(&self, limit: u64) -> usize {
    let groups = self.groups.partition_point(|group| group.lowest < limit);
    // only the last one of these can also hold others
    let start = groups.saturating_sub(1).saturating_mul(GROUP);
    let rest = (start..self.count).map(|index| self.get(index));
    let below = rest.take_while(|number| number.is_some_and(|number| number < limit));
    start.saturating_add(below.count())
  }
}

fn low_word(bits: u128) -> u64 {
  u64::try_from(bits & u128::from(u64::MAX)).unwrap_or(0)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  // near each other, far from each other, and both beside each other
  fn numbers() -> impl Strategy<Value = Vec<u64>> {
    let number = prop_oneof![
      8 => 1_000_000u64..1_000_050,
      1 => 0u64..1 << 40,
      1 => any::<u64>(),
      1 => Just(0),
      1 => Just(u64::MAX),
    ];
    prop_oneof![
      prop::collection::vec(number, 0..300),
      prop::collection::vec(5u64..90, 0..300),
      prop::collection::vec(Just(7u64), 0..300),
    ]
  }

  proptest! {
    #[test]
    fn it_gives_back_what_a_plain_list_gives(
      mut numbers in numbers(),
      sorted in any::<bool>(),
      limits in prop::collection::vec(any::<u64>(), 5),
    ) {
      if sorted {
        numbers.sort_unstable();
      }
      let list: NumberList = numbers.iter().copied().collect();
      prop_assert_eq!(list.count(), numbers.len());
      for index in 0..numbers.len() + 130 {
        prop_assert_eq!(list.get(index), numbers.get(index).copied());
      }
      if sorted {
        let around = numbers.iter().flat_map(|number| [*number, number.saturating_add(1)]);
        for limit in around.chain(limits) {
          let below = numbers.partition_point(|number| *number < limit);
          prop_assert_eq!(list.below(limit), below, "below {}", limit);
        }
      }
    }
  }

  #[test]
  fn a_number_takes_little_more_than_the_bits_that_differ() {
    let numbers = (0..1_000_000u64).map(|number| (1 << 50) + number * 3);
    let list: NumberList = numbers.collect();
    let bytes = size_of_val(&*list.words) + size_of_val(&*list.groups);
    assert!(bytes < 1_300_000, "{bytes}");
  }
}
