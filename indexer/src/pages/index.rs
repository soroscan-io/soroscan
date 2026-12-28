//! How much contracts are used, out of the index.
//!
//! Numbers are not told at all once the index is a day behind: "in 7 days"
//! would be wrong for them. What is asked for one by one never takes more than
//! two connections, and leaves each of them alone for most of the time, so
//! readers of pages cannot crowd out the API.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Instant;

use deadpool_postgres::Pool;
use jiff::{SignedDuration, Timestamp};
use tokio::sync::Semaphore;
use tokio::time::sleep;

use super::address::contract_key;
use crate::activity::{Activities, Activity, Counts, Period, counts};
use crate::error::Result;
use crate::post_quantum::report::{Report, report};
use crate::query::freshness;
use crate::recent::Recent;

const OLDEST: SignedDuration = SignedDuration::from_hours(24);
const KEPT: SignedDuration = SignedDuration::from_mins(10);
const MOST_KEPT: usize = 2000;
const AT_ONCE: usize = 2;
/// How much longer a connection rests after a count than the count took.
const REST: u32 = 3;

// more ledgers than the network closes in the time that numbers may be old
const AHEAD: u32 = 50_000;

/// How much something was used within 7 days.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Use {
  pub calls: u64,
  /// The one that was called the most, if any was.
  pub function: Option<String>,
  /// The hour of the first call ever, which can lie behind `until`.
  pub since: Option<Timestamp>,
  /// When the 7 days ended, which is less than a day ago.
  pub until: Timestamp,
}

impl Use {
  /// Whether the 7 days say anything about it. They end before today, and it
  /// can be as new as that.
  pub fn is_counted(&self) -> bool {
    self.calls > 0 || self.since.is_none_or(|since| since < self.until)
  }
}

fn uses(counts: Counts) -> impl Iterator<Item = (String, Use)> {
  let until = counts.to;
  counts.contracts.into_iter().map(move |counted| {
    let calls = counted.calls.try_into().unwrap_or(0);
    let used = Use {
      calls,
      function: counted.function.filter(|_| calls > 0),
      since: counted.first_hour,
      until,
    };
    (counted.contract, used)
  })
}

/// What is known before anybody asks.
#[derive(Debug, Clone, Default)]
pub struct Numbers {
  /// By the address, for every contract that was asked for beforehand.
  pub uses: HashMap<String, Use>,
  pub day: Option<Arc<Activity>>,
  pub post_quantum: Option<Arc<Report>>,
  newest: Option<(u32, Timestamp)>,
}

impl Numbers {
  fn is_told(&self) -> bool {
    self
      .newest
      .is_some_and(|(_, closed_at)| is_recent(closed_at))
  }

  /// Whether the network cannot have closed this ledger yet.
  pub fn is_ahead(&self, sequence: u32) -> bool {
    let newest = self.newest.map(|(newest, _)| newest);
    newest.is_some_and(|newest| sequence > newest.saturating_add(AHEAD))
  }
}

fn is_recent(moment: Timestamp) -> bool {
  Timestamp::now().duration_since(moment) < OLDEST
}

pub struct Index {
  pool: Pool,
  activities: Activities,
  numbers: RwLock<Arc<Numbers>>,
  asked: Arc<Recent<String, Option<Use>>>,
  turns: Arc<Semaphore>,
}

impl Index {
  pub fn new(pool: Pool) -> Self {
    Self {
      pool,
      activities: Activities::default(),
      numbers: RwLock::default(),
      asked: Arc::new(Recent::new(MOST_KEPT)),
      turns: Arc::new(Semaphore::new(AT_ONCE)),
    }
  }

  pub fn numbers(&self) -> Arc<Numbers> {
    let numbers = match self.numbers.read() {
      Ok(numbers) => Arc::clone(&numbers),
      Err(broken) => Arc::clone(&broken.into_inner()),
    };
    if numbers.is_told() {
      numbers
    } else {
      Arc::default()
    }
  }

  /// Counts the contracts with these addresses anew. After an error the last
  /// numbers stay.
  pub async fn renew(&self, contracts: impl Iterator<Item = &String>) -> Result<()> {
    let keys: Vec<[u8; 32]> = contracts
      .filter_map(|address| contract_key(address))
      .collect();
    let Some(fresh) = freshness(&self.pool).await? else {
      return Ok(());
    };
    let counted = counts(&self.pool, Period::Week, &keys).await?;
    let day = self.activities.of(&self.pool, Period::Day).await;
    let post_quantum = report(&self.pool).await.unwrap_or_else(|error| {
      eprintln!("pages: post-quantum signatures: {error}");
      None // the other numbers do not depend on them
    });
    let numbers = Arc::new(Numbers {
      uses: counted.into_iter().flat_map(uses).collect(),
      day: day.unwrap_or_default(), // it tells its own errors
      post_quantum: post_quantum.map(Arc::new),
      newest: Some((fresh.last_ledger, fresh.closed_at)),
    });
    match self.numbers.write() {
      Ok(mut known) => *known = numbers,
      Err(broken) => *broken.into_inner() = numbers,
    }
    Ok(())
  }

  /// How much a contract is used that was not counted beforehand, which is found
  /// out only with `may_ask`. None as long as it is not known, also after an
  /// error, which `renew` tells too. A count goes on when its caller leaves, and
  /// the next one gets it.
  pub async fn use_of(&self, address: &str, may_ask: bool) -> Option<Use> {
    self.numbers().newest?;
    let address = address.to_owned();
    if let Some(known) = self.asked.get(&address) {
      return known;
    }
    let key = contract_key(&address).filter(|_| may_ask)?;
    let turn = Arc::clone(&self.turns).acquire_owned().await.ok()?;
    // somebody else may have waited for the same one
    if let Some(known) = self.asked.get(&address) {
      return known;
    }
    let (pool, asked) = (self.pool.clone(), Arc::clone(&self.asked));
    let count = async move {
      let started = Instant::now();
      let counts = counts(&pool, Period::Week, &[key]).await;
      let rest = started.elapsed().saturating_mul(REST);
      tokio::spawn(async move {
        sleep(rest).await;
        drop(turn);
      });
      let found = uses(counts.ok()??).next().map(|(_, used)| used);
      asked.put(address, found.clone(), KEPT);
      found
    };
    tokio::spawn(count).await.ok()?
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::examples::{UNKNOWN, used};
  use crate::store::connect;
  use std::time::Duration;

  // up to date, with a database that nobody can reach
  fn index() -> Index {
    let index = Index::new(connect("postgres://nobody@127.0.0.1:1/none").unwrap());
    *index.numbers.write().unwrap() = Arc::new(Numbers {
      newest: Some((60_000_000, Timestamp::now())),
      ..Numbers::default()
    });
    index
  }

  #[tokio::test(start_paused = true)]
  async fn a_connection_rests_after_each_count() {
    let index = index();
    assert_eq!(index.use_of(UNKNOWN, true).await, None);
    assert_eq!(index.turns.available_permits(), 1);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(index.turns.available_permits(), 2);
  }

  #[tokio::test(start_paused = true)]
  async fn a_contract_is_counted_once_for_all_who_wait_for_it() {
    let index = index();
    let turns = Arc::clone(&index.turns).acquire_many_owned(2).await;
    let counted = used(7, "swap", None);
    let count = async {
      let found = Some(counted.clone());
      index.asked.put(UNKNOWN.to_owned(), found, KEPT);
      drop(turns);
    };
    let (told, ()) = tokio::join!(index.use_of(UNKNOWN, true), count);
    assert_eq!(told, Some(counted));
    assert_eq!(index.turns.available_permits(), 2);
  }

  #[tokio::test(start_paused = true)]
  async fn only_who_may_ask_lets_it_count() {
    let index = index();
    assert_eq!(index.use_of(UNKNOWN, false).await, None);
    assert_eq!(index.turns.available_permits(), 2);
    let counted = Some(used(7, "swap", None));
    index.asked.put(UNKNOWN.to_owned(), counted.clone(), KEPT);
    assert_eq!(index.use_of(UNKNOWN, false).await, counted);
  }

  #[test]
  fn tells_no_numbers_once_the_index_is_a_day_behind() {
    let ago = |hours| {
      let at = Timestamp::now() - SignedDuration::from_hours(hours);
      Numbers {
        newest: Some((60_000_000, at)),
        ..Numbers::default()
      }
    };
    assert!(ago(23).is_told());
    assert!(!ago(24).is_told());
    assert!(!Numbers::default().is_told());
  }

  #[test]
  fn a_ledger_is_ahead_when_a_day_cannot_reach_it() {
    let numbers = Numbers {
      newest: Some((60_000_000, Timestamp::now())),
      ..Numbers::default()
    };
    // one closes every five seconds or so
    assert!(!numbers.is_ahead(60_020_000));
    assert!(numbers.is_ahead(60_050_001));
    assert!(!Numbers::default().is_ahead(u32::MAX));
  }
}
