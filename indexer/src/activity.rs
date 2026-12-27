use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use deadpool_postgres::{Object, Pool, Transaction};
use jiff::Timestamp;
use serde::Serialize;
use stellar_strkey::Contract;
use tokio::sync::Mutex;
use tokio_postgres::Row;
use tokio_postgres::types::{FromSqlOwned, ToSql};

use crate::error::{Error, Result};
use crate::query::{REQUEST_LIMIT, deadline, freshness, limit_time};
use crate::store::{Lease, bytes32};

const HOUR: i64 = 3600;
const DAY: i64 = 24 * HOUR;

const BUSIEST: usize = 100;
const RISING: usize = 50;
const NEW: usize = 50;
const FALLING: usize = 50;

// whoever waited for a count that failed would otherwise start the next one at
// once, one after the other
const REST: Duration = Duration::from_secs(5);

// the database ends every query in time, but not when its connection is lost
const GIVEN_UP: Duration = Duration::from_secs(40);

/// How much time an answer covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Period {
  Day,
  Week,
  Month,
  Year,
}

impl Period {
  pub fn named(name: &str) -> Option<Self> {
    match name {
      "day" => Some(Self::Day),
      "week" => Some(Self::Week),
      "month" => Some(Self::Month),
      "year" => Some(Self::Year),
      _ => None,
    }
  }

  // the seconds of a step, and how many steps there are
  fn steps(self) -> (i64, i64) {
    match self {
      Self::Day => (HOUR, 24),
      Self::Week => (DAY, 7),
      Self::Month => (DAY, 30),
      Self::Year => (7 * DAY, 52),
    }
  }
}

/// Which contracts were called in a period, and how that changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Activity {
  pub from: Timestamp,
  /// The first moment that no longer counts.
  pub to: Timestamp,
  pub step_seconds: i64,
  /// Counts all contracts, listed or not, as do the numbers up to `steps`.
  pub calls: i64,
  /// The same length of time right before `from`. None when the index does not
  /// reach back to its start, and too low while older ledgers are still being
  /// filled in behind the checkpoint.
  pub calls_before: Option<i64>,
  pub contracts: usize,
  pub new_contracts: usize,
  pub steps: Vec<i64>,
  pub busiest: Vec<Called>,
  pub rising: Vec<Called>,
  pub new: Vec<Called>,
  /// May hold contracts that nobody called any more, which are not among
  /// `contracts`.
  pub falling: Vec<Called>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Called {
  pub contract: String,
  /// The function most of the calls went to, or most of those before when there
  /// were none.
  pub function: String,
  pub calls: i64,
  pub calls_before: Option<i64>,
  /// Only on a contract that was never called before the period.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub first_called_at: Option<Timestamp>,
  pub steps: Vec<i64>,
}

/// The last answer for each period. They are counted apart from each other, so
/// that a slow one does not hold up the rest.
#[derive(Debug, Default)]
pub struct Activities {
  day: Arc<Mutex<Kept>>,
  week: Arc<Mutex<Kept>>,
  month: Arc<Mutex<Kept>>,
  year: Arc<Mutex<Kept>>,
}

impl Activities {
  /// None while nothing is indexed. One caller counts while the others wait
  /// for its result, which stays until the index reaches the next hour, or for
  /// the longer periods the next day. A count goes on when its caller leaves.
  /// After an error it rests for a moment and gives the last answer, if there
  /// is one.
  pub async fn of(&self, pool: &Pool, period: Period) -> Result<Option<Arc<Activity>>> {
    let kept = match period {
      Period::Day => &self.day,
      Period::Week => &self.week,
      Period::Month => &self.month,
      Period::Year => &self.year,
    };
    let mut kept = Arc::clone(kept).lock_owned().await;
    let pool = pool.clone();
    // the lock goes along, so callers that leave cannot start a second count
    tokio::spawn(async move { kept.answer(&pool, period).await }).await?
  }
}

#[derive(Debug, Default)]
struct Kept {
  last: Option<Arc<Activity>>,
  rests_until: Option<Instant>,
}

impl Kept {
  async fn answer(&mut self, pool: &Pool, period: Period) -> Result<Option<Arc<Activity>>> {
    if self.rests_until.is_none_or(|end| Instant::now() >= end) {
      match tokio::time::timeout(GIVEN_UP, self.up_to_date(pool, period)).await {
        Ok(Ok(answer)) => return Ok(answer),
        Ok(Err(error)) => eprintln!("api: activity {period:?}: {error}"), // its caller may have left
        Err(_) => eprintln!("api: activity {period:?}: the database never answered"),
      }
      self.rests_until = Some(deadline(Instant::now(), REST));
    }
    // the last answer is not wrong, only older, and `to` says how old
    let failed = || Error::Usage("the last count failed a moment ago".to_owned());
    self.last.clone().map(Some).ok_or_else(failed)
  }

  async fn up_to_date(&mut self, pool: &Pool, period: Period) -> Result<Option<Arc<Activity>>> {
    let Some(fresh) = freshness(pool).await? else {
      return Ok(None);
    };
    let span = Span::new(period, fresh.closed_at)?;
    if self.last.as_ref().is_none_or(|last| last.to != span.to) {
      let mut lease = Lease::new(pool).await?;
      let activity = count(lease.client()?, &span).await;
      lease.release();
      self.last = Some(Arc::new(activity?));
    }
    Ok(self.last.clone())
  }
}

// every bound is the start of an hour, as in the table of counts
struct Span {
  before: Timestamp,
  from: Timestamp,
  to: Timestamp,
  step: i64,
  starts: Vec<Timestamp>,
}

impl Span {
  // calls stored beyond a gap closed after `reached`, so they stay outside
  fn new(period: Period, reached: Timestamp) -> Result<Self> {
    let (step, steps) = period.steps();
    let unit = step.min(DAY);
    let end = reached.as_second().div_euclid(unit).saturating_mul(unit);
    let back = |steps: i64| moment(end.saturating_sub(steps.saturating_mul(step)));
    Ok(Self {
      before: back(steps.saturating_mul(2))?,
      from: back(steps)?,
      to: back(0)?,
      step,
      starts: (1..=steps).rev().map(back).collect::<Result<_>>()?,
    })
  }
}

fn moment(second: i64) -> Result<Timestamp> {
  Timestamp::from_second(second).map_err(|error| Error::Usage(format!("second {second}: {error}")))
}

#[derive(Debug, Clone, Default)]
struct Tally {
  calls: i64,
  before: Option<i64>, // None when the index does not know all of that time
  functions: BTreeMap<i32, i64>,
  functions_before: BTreeMap<i32, i64>,
  steps: BTreeMap<Timestamp, i64>,
  first_hour: Option<Timestamp>, // only when it lies in the period
}

impl Tally {
  // no step means the time before the period
  fn add(&mut self, function: i32, step: Option<Timestamp>, calls: i64) {
    let Some(step) = step else {
      self.before = self.before.map(|before| before.saturating_add(calls));
      let sum = self.functions_before.entry(function).or_default();
      *sum = sum.saturating_add(calls);
      return;
    };
    self.calls = self.calls.saturating_add(calls);
    for sum in [
      self.functions.entry(function).or_default(),
      self.steps.entry(step).or_default(),
    ] {
      *sum = sum.saturating_add(calls);
    }
  }

  fn called(&self) -> Option<i64> {
    (self.calls > 0).then_some(self.calls)
  }

  fn gain(&self) -> Option<i64> {
    let gain = self.calls.saturating_sub(self.before?);
    (self.first_hour.is_none() && gain > 0).then_some(gain)
  }

  fn fall(&self) -> Option<i64> {
    let fall = self.before?.saturating_sub(self.calls);
    (fall > 0).then_some(fall)
  }

  // the one that was indexed first wins a tie
  fn top_function(&self) -> Option<i32> {
    let functions = if self.calls > 0 {
      &self.functions
    } else {
      &self.functions_before
    };
    let most = |(function, calls): &(&i32, &i64)| (**calls, Reverse(**function));
    let top = functions.iter().max_by_key(most);
    top.map(|(function, _)| *function)
  }

  fn steps(&self, span: &Span) -> Vec<i64> {
    let calls = |start| self.steps.get(start).copied().unwrap_or(0);
    span.starts.iter().map(calls).collect()
  }
}

type Tallies = BTreeMap<i32, Tally>;

// the contracts with the largest numbers, without those that have none. On a
// tie the one that was indexed first comes first
fn most(
  contracts: &Tallies,
  listed: usize,
  number: impl Fn(&Tally) -> Option<i64>,
) -> Vec<(i32, &Tally)> {
  let mut found: Vec<_> = contracts
    .iter()
    .filter_map(|(id, tally)| Some((Reverse(number(tally)?), *id, tally)))
    .collect();
  found.sort_unstable_by_key(|(number, id, _)| (*number, *id));
  found.truncate(listed);
  found
    .into_iter()
    .map(|(_, id, tally)| (id, tally))
    .collect()
}

async fn count(client: &mut Object, span: &Span) -> Result<Activity> {
  let count = Count {
    transaction: client.transaction().await?,
    until: deadline(Instant::now(), REQUEST_LIMIT),
    span,
  };
  let (whole, contracts) = count.tallies().await?;
  let new = |tally: &Tally| tally.first_hour.map(|_| tally.calls);
  Ok(Activity {
    from: span.from,
    to: span.to,
    step_seconds: span.step,
    calls: whole.calls,
    calls_before: whole.before,
    contracts: contracts.values().filter_map(Tally::called).count(),
    new_contracts: contracts.values().filter_map(new).count(),
    steps: whole.steps(span),
    busiest: count
      .listed(most(&contracts, BUSIEST, Tally::called))
      .await?,
    rising: count.listed(most(&contracts, RISING, Tally::gain)).await?,
    new: count.listed(most(&contracts, NEW, new)).await?,
    falling: count.listed(most(&contracts, FALLING, Tally::fall)).await?,
  })
}

// one count: its connection, its deadline and the time it covers
struct Count<'a> {
  transaction: Transaction<'a>,
  until: Instant,
  span: &'a Span,
}

impl Count<'_> {
  async fn rows(&self, sql: &str, params: &[&(dyn ToSql + Sync)]) -> Result<Vec<Row>> {
    limit_time(&self.transaction, self.until).await?;
    Ok(self.transaction.query(sql, params).await?)
  }

  // the second column by the id in the first
  async fn by_id<T: FromSqlOwned>(&self, sql: &str, ids: &[i32]) -> Result<HashMap<i32, T>> {
    let rows = self.rows(sql, &[&ids]).await?;
    rows
      .iter()
      .map(|row| Ok((row.try_get(0)?, row.try_get(1)?)))
      .collect()
  }

  // of all contracts together, and of each one that was called in the period or
  // in the time before
  async fn tallies(&self) -> Result<(Tally, Tallies)> {
    let Span {
      before, from, to, ..
    } = self.span;
    // an index that starts within an hour does not know all of it
    let sql = "SELECT 1 FROM contract_hours WHERE hour < $1 LIMIT 1";
    let reaches = !self.rows(sql, &[before]).await?.is_empty();
    let empty = Tally {
      before: reaches.then_some(0),
      ..Tally::default()
    };
    let (mut whole, mut contracts) = (empty.clone(), Tallies::new());
    let sql = "SELECT contract_id, function,
        CASE WHEN hour >= $2 THEN date_bin($4::bigint * interval '1 second', hour, $2) END,
        sum(calls)::bigint
      FROM contract_hours WHERE hour >= $1 AND hour < $3 GROUP BY 1, 2, 3";
    for row in self.rows(sql, &[before, from, to, &self.span.step]).await? {
      let (function, step, calls) = (row.try_get(1)?, row.try_get(2)?, row.try_get(3)?);
      whole.add(function, step, calls);
      let contract = contracts.entry(row.try_get(0)?);
      contract
        .or_insert_with(|| empty.clone())
        .add(function, step, calls);
    }

    let sql =
      "SELECT called.id, (SELECT min(hour) FROM contract_hours WHERE contract_id = called.id)
      FROM unnest($1::int[]) AS called(id)";
    let called: Vec<i32> = contracts
      .iter()
      .filter(|(_, tally)| tally.calls > 0)
      .map(|(id, _)| *id)
      .collect();
    let first_hours = self.by_id(sql, &called).await?;
    for (id, tally) in &mut contracts {
      tally.first_hour = first_hours.get(id).copied().filter(|hour| hour >= from);
    }
    Ok((whole, contracts))
  }

  async fn listed(&self, contracts: Vec<(i32, &Tally)>) -> Result<Vec<Called>> {
    let ids: Vec<i32> = contracts.iter().map(|(id, _)| *id).collect();
    let sql = "SELECT id::int, contract_id FROM contracts WHERE id = ANY($1)";
    let addresses: HashMap<i32, Vec<u8>> = self.by_id(sql, &ids).await?;
    let ids: Vec<i32> = contracts
      .iter()
      .filter_map(|(_, tally)| tally.top_function())
      .collect();
    let sql = "SELECT id::int, name FROM functions WHERE id = ANY($1)";
    let functions: HashMap<i32, String> = self.by_id(sql, &ids).await?;

    let mut out = Vec::with_capacity(contracts.len());
    for (id, tally) in contracts {
      let nameless = || Error::Usage(format!("contract {id} is counted, but a name is missing"));
      let address = addresses.get(&id).ok_or_else(nameless)?;
      let function = tally.top_function().and_then(|id| functions.get(&id));
      out.push(Called {
        contract: format!("{}", Contract(bytes32(address)?)),
        function: function.ok_or_else(nameless)?.clone(),
        calls: tally.calls,
        calls_before: tally.before,
        first_called_at: match tally.first_hour {
          Some(hour) => Some(self.first_call(id, hour).await?),
          None => None,
        },
        steps: tally.steps(self.span),
      });
    }
    Ok(out)
  }

  // with fixed bounds the database opens a single chunk, where the calls of a
  // contract lie in the order of their ledgers
  async fn first_call(&self, contract: i32, hour: Timestamp) -> Result<Timestamp> {
    let sql = "SELECT ledger_closed_at FROM contract_transactions
      WHERE contract_id = $1 AND ledger_closed_at >= $2 AND ledger_closed_at < $3
      ORDER BY ledger LIMIT 1";
    let end = moment(hour.as_second().saturating_add(HOUR))?;
    let rows = self.rows(sql, &[&contract, &hour, &end]).await?;
    let first = rows.first().ok_or_else(|| {
      Error::Usage(format!(
        "contract {contract} is counted at {hour} without a stored call"
      ))
    })?;
    Ok(first.try_get(0)?)
  }
}
