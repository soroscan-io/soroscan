use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::ops::Range;
use std::vec::IntoIter;

use crate::error::Result;

/// Items of a file in order, read block by block. A part can be larger than
/// the memory, so its items go by one at a time.
pub struct Items<T, R> {
  read: R,
  blocks: Range<usize>,
  waiting: IntoIter<T>,
}

impl<T, R: FnMut(usize) -> Result<Vec<T>>> Items<T, R> {
  pub fn new(blocks: usize, read: R) -> Self {
    Self {
      read,
      blocks: 0..blocks,
      waiting: Vec::new().into_iter(),
    }
  }
}

impl<T, R: FnMut(usize) -> Result<Vec<T>>> Iterator for Items<T, R> {
  type Item = Result<T>;

  fn next(&mut self) -> Option<Result<T>> {
    loop {
      if let Some(item) = self.waiting.next() {
        return Some(Ok(item));
      }
      match (self.read)(self.blocks.next()?) {
        Ok(items) => self.waiting = items.into_iter(),
        Err(error) => return Some(Err(error)),
      }
    }
  }
}

/// Hands out items in slices of the same size, the last one shorter, with
/// their number.
pub fn for_blocks<T>(
  mut items: impl Iterator<Item = Result<T>>,
  size: usize,
  mut work: impl FnMut(usize, &[T]) -> Result<()>,
) -> Result<()> {
  let mut block = Vec::with_capacity(size);
  for number in 0.. {
    block.clear();
    for item in items.by_ref().take(size) {
      block.push(item?);
    }
    if !block.is_empty() {
      work(number, &block)?;
    }
    if block.len() < size {
      break;
    }
  }
  Ok(())
}

/// Sorted streams as a single one. Of items with equal keys that of the
/// earlier stream comes first.
pub struct Joined<I, T, K> {
  streams: Vec<I>,
  key: fn(&T) -> K,
  // the next item of each stream
  items: Vec<Option<T>>,
  order: BinaryHeap<Reverse<(K, usize)>>,
  // streams whose next item is not read yet
  unread: Vec<usize>,
}

impl<I, T, K: Ord> Joined<I, T, K> {
  pub fn new(streams: impl IntoIterator<Item = I>, key: fn(&T) -> K) -> Self {
    let streams: Vec<I> = streams.into_iter().collect();
    Self {
      key,
      items: streams.iter().map(|_| None).collect(),
      order: BinaryHeap::new(),
      unread: (0..streams.len()).collect(),
      streams,
    }
  }
}

impl<T, K: Ord, I: Iterator<Item = Result<T>>> Iterator for Joined<I, T, K> {
  type Item = Result<T>;

  fn next(&mut self) -> Option<Result<T>> {
    while let Some(number) = self.unread.pop() {
      let item = match self.streams.get_mut(number)?.next() {
        None => continue,
        Some(Err(error)) => return Some(Err(error)),
        Some(Ok(item)) => item,
      };
      self.order.push(Reverse(((self.key)(&item), number)));
      *self.items.get_mut(number)? = Some(item);
    }
    let Reverse((_, number)) = self.order.pop()?;
    self.unread.push(number);
    self.items.get_mut(number)?.take().map(Ok)
  }
}

/// The items of several files one after the other. Only one file is open.
pub fn chained<S, T, I: Iterator<Item = Result<T>>>(
  sources: impl IntoIterator<Item = S>,
  open: impl Fn(S) -> Result<I>,
) -> impl Iterator<Item = Result<T>> {
  let mut sources = sources.into_iter();
  let mut items: Option<I> = None;
  std::iter::from_fn(move || {
    loop {
      if let Some(item) = items.as_mut().and_then(Iterator::next) {
        return Some(item);
      }
      match open(sources.next()?) {
        Ok(next) => items = Some(next),
        Err(error) => return Some(Err(error)),
      }
    }
  })
}

/// Adds items that follow each other and are the same to the first of them.
pub fn folded<T>(
  items: impl Iterator<Item = Result<T>>,
  same: fn(&T, &T) -> bool,
  add: fn(&mut T, &T),
) -> impl Iterator<Item = Result<T>> {
  let mut items = items.peekable();
  std::iter::from_fn(move || {
    let mut first = match items.next()? {
      Ok(first) => first,
      failed => return Some(failed),
    };
    let is_same = |first: &T, next: &Result<T>| matches!(next, Ok(next) if same(first, next));
    while let Some(Ok(next)) = items.next_if(|next| is_same(&first, next)) {
      add(&mut first, &next);
    }
    Some(Ok(first))
  })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::error::Error;
  use proptest::prelude::*;

  fn whole<T>(items: impl Iterator<Item = Result<T>>) -> Vec<T> {
    items.map(Result::unwrap).collect()
  }

  proptest! {
    #[test]
    fn joined_streams_are_sorted_and_whole(
      mut streams in prop::collection::vec(prop::collection::vec(0u8..20, 0..30), 0..6),
    ) {
      let mut wanted = Vec::new();
      for (number, stream) in streams.iter_mut().enumerate() {
        stream.sort_unstable();
        wanted.extend(stream.iter().map(|value| (*value, number)));
      }
      wanted.sort_unstable();
      let numbered = (0usize..).zip(&streams);
      let numbered = numbered.map(|(number, stream)| stream.iter().map(move |value| Ok((*value, number))));
      let joined = Joined::new(numbered, |(value, _): &(u8, usize)| *value);
      prop_assert_eq!(whole(joined), wanted);
    }

    #[test]
    fn chained_files_follow_each_other(
      files in prop::collection::vec(prop::collection::vec(any::<u8>(), 0..5), 0..6),
    ) {
      let open = |file: &Vec<u8>| Ok(file.clone().into_iter().map(Ok));
      prop_assert_eq!(whole(chained(&files, open)), files.concat());
    }

    #[test]
    fn equal_items_are_added_up(items in prop::collection::vec((0u8..3, 1u32..9), 0..40)) {
      let mut wanted: Vec<(u8, u32)> = Vec::new();
      for (key, value) in &items {
        match wanted.last_mut().filter(|last| last.0 == *key) {
          Some(last) => last.1 += value,
          None => wanted.push((*key, *value)),
        }
      }
      let folded = folded(items.into_iter().map(Ok), |one, other| one.0 == other.0, |one, other| one.1 += other.1);
      prop_assert_eq!(whole(folded), wanted);
    }

    #[test]
    fn blocks_hold_every_item_once(items in 0usize..50, size in 1usize..12) {
      let mut found = Vec::new();
      for_blocks((0..items).map(Ok), size, |number, block| {
        assert_eq!(found.len(), number * size);
        assert!(!block.is_empty());
        found.extend_from_slice(block);
        Ok(())
      }).unwrap();
      prop_assert_eq!(found, Vec::from_iter(0..items));
    }
  }

  fn broken(block: usize) -> Result<Vec<usize>> {
    match block {
      2 => Err(Error::NotAvailable(2)),
      _ => Ok(vec![block; block]),
    }
  }

  #[test]
  fn an_error_comes_through() {
    let items: Vec<_> = Items::new(3, broken).collect();
    assert!(matches!(items[..], [Ok(1), Err(Error::NotAvailable(2))]));
    let joined = Joined::new([Items::new(1, broken), Items::new(3, broken)], |item| *item);
    assert!(joined.collect::<Result<Vec<_>>>().is_err());
    let chained: Vec<_> = chained([2, 3], |blocks| Ok(Items::new(blocks, broken))).collect();
    assert!(matches!(
      chained[..],
      [Ok(1), Ok(1), Err(Error::NotAvailable(2))]
    ));
    let unopened = self::chained([1, 2], |block| Ok(broken(block)?.into_iter().map(Ok)));
    assert!(unopened.collect::<Result<Vec<_>>>().is_err());
    let folded = folded(Items::new(3, broken), |one, other| one == other, |_, _| {});
    assert!(folded.collect::<Result<Vec<_>>>().is_err());
    assert!(for_blocks(Items::new(3, broken), 5, |_, _| Ok(())).is_err());
  }
}
