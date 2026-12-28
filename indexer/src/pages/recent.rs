//! Answers that are kept for a while, so that nobody is asked twice.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::sync::{Mutex, MutexGuard, PoisonError};

use jiff::{SignedDuration, Timestamp};

struct Entries<K, V> {
  by_key: HashMap<K, (V, Timestamp)>,
  order: VecDeque<K>, // oldest first
}

/// Holds at most so many answers. A new one takes the place of the oldest.
pub struct Recent<K, V> {
  entries: Mutex<Entries<K, V>>,
  most: usize,
}

impl<K: Hash + Eq + Clone, V: Clone> Recent<K, V> {
  pub fn new(most: usize) -> Self {
    Self {
      entries: Mutex::new(Entries {
        by_key: HashMap::new(),
        order: VecDeque::new(),
      }),
      most,
    }
  }

  // every change below is complete before the lock is given back
  fn entries(&self) -> MutexGuard<'_, Entries<K, V>> {
    self.entries.lock().unwrap_or_else(PoisonError::into_inner)
  }

  /// None once its time is over.
  pub fn get(&self, key: &K) -> Option<V> {
    let entries = self.entries();
    let (value, until) = entries.by_key.get(key)?;
    (Timestamp::now() < *until).then(|| value.clone())
  }

  pub fn put(&self, key: K, value: V, kept: SignedDuration) {
    let until = Timestamp::now().checked_add(kept).unwrap_or(Timestamp::MIN);
    let mut entries = self.entries();
    if entries.by_key.insert(key.clone(), (value, until)).is_none() {
      entries.order.push_back(key);
    }
    while entries.order.len() > self.most {
      let Some(oldest) = entries.order.pop_front() else {
        break;
      };
      entries.by_key.remove(&oldest);
    }
  }
}

#[cfg(test)]
impl<K: Hash + Eq + Clone, V: Clone> Recent<K, V> {
  pub fn time_left(&self, key: &K) -> Option<SignedDuration> {
    let entries = self.entries();
    let (_, until) = entries.by_key.get(key)?;
    Some(until.duration_since(Timestamp::now()))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const HOUR: SignedDuration = SignedDuration::from_hours(1);

  #[test]
  fn keeps_the_newest_ones_for_their_time() {
    let recent = Recent::new(2);
    recent.put("a", 1, HOUR);
    recent.put("b", 2, SignedDuration::ZERO);
    assert_eq!((recent.get(&"a"), recent.get(&"b")), (Some(1), None));
    recent.put("b", 3, HOUR);
    assert_eq!(recent.get(&"b"), Some(3));
    recent.put("c", 4, HOUR);
    assert_eq!(recent.get(&"a"), None);
    assert_eq!((recent.get(&"b"), recent.get(&"c")), (Some(3), Some(4)));
    assert_eq!(recent.entries().by_key.len(), 2);
  }
}
