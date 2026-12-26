use std::cmp::Reverse;
use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

use deadpool_postgres::{Object, Pool, Transaction};
use jiff::Timestamp;
use serde::Serialize;
use stellar_strkey::Contract;
use tokio_postgres::types::FromSqlOwned;

use crate::error::{Error, Result};
use crate::query::{REQUEST_LIMIT, deadline, freshness, limit_time};
use crate::store::{Lease, bytes32};

// a day is counted in steps, so that no query reads all of it and each call
// is read only once
const STEP_SECONDS: i64 = 600;
const STEPS: i64 = 144;

const LISTED: usize = 20;

// whoever waited for a count that failed would otherwise start the next one at
// once, one after the other
const REST: Duration = Duration::from_secs(5);

/// The contracts called the most in the last day the index is complete for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Ranking {
  pub from: Timestamp,
  /// The first moment that no longer counts.
  pub to: Timestamp,
  /// The calls of all contracts, listed or not.
  pub calls: i64,
  pub contracts: Vec<Busy>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Busy {
  pub contract: String,
  pub calls: i64,
  /// The function most of these calls went to.
  pub function: String,
}

// by contract and function, both under their number in the database
type Counts = HashMap<(i32, i32), i64>;

struct Tally {
  calls: i64,
  top: (i64, Reverse<i32>), // the first one indexed wins a tie
}

/// Keeps what it counted: the calls of a step no longer change once the index
/// is complete beyond it.
#[derive(Debug, Default)]
pub struct Busiest {
  steps: BTreeMap<i64, Counts>,
  last: Option<(i64, Ranking)>,
  rests_until: Option<Instant>,
}

impl Busiest {
  /// None while nothing is indexed. After an error it rests for a moment, and
  /// then goes on where it stopped.
  pub async fn ranking(&mut self, pool: &Pool) -> Result<Option<Ranking>> {
    if self.rests_until.is_some_and(|end| Instant::now() < end) {
      return Err(Error::Usage(
        "the last count failed a moment ago".to_owned(),
      ));
    }
    let ranking = self.up_to_date(pool).await;
    self.rests_until = ranking.is_err().then(|| deadline(Instant::now(), REST));
    ranking
  }

  async fn up_to_date(&mut self, pool: &Pool) -> Result<Option<Ranking>> {
    let Some(fresh) = freshness(pool).await? else {
      return Ok(None);
    };
    let end = fresh.closed_at.as_second().div_euclid(STEP_SECONDS);
    if let Some((counted, ranking)) = &self.last
      && *counted == end
    {
      return Ok(Some(ranking.clone()));
    }
    let mut lease = Lease::new(pool).await?;
    let ranking = self.count(lease.client()?, end).await;
    lease.release();
    let ranking = ranking?;
    self.last = Some((end, ranking.clone()));
    Ok(Some(ranking))
  }

  async fn count(&mut self, client: &mut Object, end: i64) -> Result<Ranking> {
    let until = deadline(Instant::now(), REQUEST_LIMIT);
    let transaction = client.transaction().await?;
    let start = end.saturating_sub(STEPS);
    self.steps = self.steps.split_off(&start);
    for step in start..end {
      if let Entry::Vacant(uncounted) = self.steps.entry(step) {
        limit_time(&transaction, until).await?;
        uncounted.insert(count_step(&transaction, step).await?);
      }
    }
    let tallies = tally(self.steps.values());
    let calls = tallies.values().map(|tally| tally.calls).sum();
    limit_time(&transaction, until).await?;
    Ok(Ranking {
      from: start_of(start)?,
      to: start_of(end)?,
      calls,
      contracts: named(&transaction, ranked(tallies)).await?,
    })
  }
}

fn start_of(step: i64) -> Result<Timestamp> {
  Timestamp::from_second(step.saturating_mul(STEP_SECONDS))
    .map_err(|error| Error::Usage(format!("step {step}: {error}")))
}

async fn count_step(transaction: &Transaction<'_>, step: i64) -> Result<Counts> {
  let sql = "SELECT contract_id, function, count(*) FROM contract_transactions
    WHERE ledger_closed_at >= $1 AND ledger_closed_at < $2 GROUP BY contract_id, function";
  let bounds = (start_of(step)?, start_of(step.saturating_add(1))?);
  let rows = transaction.query(sql, &[&bounds.0, &bounds.1]).await?;
  rows
    .iter()
    .map(|row| Ok(((row.try_get(0)?, row.try_get(1)?), row.try_get(2)?)))
    .collect()
}

fn tally<'a>(steps: impl Iterator<Item = &'a Counts>) -> HashMap<i32, Tally> {
  let mut totals = Counts::new();
  for (key, calls) in steps.flatten() {
    let total = totals.entry(*key).or_default();
    *total = total.saturating_add(*calls);
  }
  let mut tallies = HashMap::new();
  for ((contract, function), calls) in totals {
    let candidate = (calls, Reverse(function));
    let tally = tallies.entry(contract).or_insert(Tally {
      calls: 0,
      top: candidate,
    });
    tally.calls = tally.calls.saturating_add(calls);
    tally.top = tally.top.max(candidate);
  }
  tallies
}

fn ranked(tallies: HashMap<i32, Tally>) -> Vec<(i32, Tally)> {
  let mut ranked: Vec<_> = tallies.into_iter().collect();
  ranked.sort_unstable_by_key(|(contract, tally)| (Reverse(tally.calls), *contract));
  ranked.truncate(LISTED);
  ranked
}

async fn named(transaction: &Transaction<'_>, ranked: Vec<(i32, Tally)>) -> Result<Vec<Busy>> {
  let contracts = ranked.iter().map(|(contract, _)| *contract).collect();
  let functions = ranked.iter().map(|(_, tally)| tally.top.1.0).collect();
  let select = "SELECT id::int, contract_id FROM contracts WHERE id = ANY($1)";
  let contracts = names::<Vec<u8>>(transaction, select, contracts).await?;
  let select = "SELECT id::int, name FROM functions WHERE id = ANY($1)";
  let functions = names::<String>(transaction, select, functions).await?;
  let nameless = |id: i32| Error::Usage(format!("a stored call points at {id}, which has no name"));
  ranked
    .into_iter()
    .map(|(contract, tally)| {
      let bytes = contracts.get(&contract).ok_or_else(|| nameless(contract))?;
      let function = tally.top.1.0;
      Ok(Busy {
        contract: format!("{}", Contract(bytes32(bytes)?)),
        calls: tally.calls,
        function: functions
          .get(&function)
          .ok_or_else(|| nameless(function))?
          .clone(),
      })
    })
    .collect()
}

async fn names<T: FromSqlOwned>(
  transaction: &Transaction<'_>,
  select: &str,
  ids: Vec<i32>,
) -> Result<HashMap<i32, T>> {
  let rows = transaction.query(select, &[&ids]).await?;
  rows
    .iter()
    .map(|row| Ok((row.try_get(0)?, row.try_get(1)?)))
    .collect()
}
