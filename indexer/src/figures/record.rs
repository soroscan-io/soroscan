use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

use deadpool_postgres::Pool;
use jiff::Timestamp;
use reqwest::{Client, Url};
use stellar_strkey::Contract;
use tokio::time::{Instant, sleep};

use super::chain::Servers;
use super::directory::{Directory, Roles, Telling, look_up};
use super::kind::Kind;
use super::members::{asked, note_asked, rate};
use super::model::{Figures, Holdings};
use super::owed::owed_now;
use super::prices::day_of;
use super::read::{Failure, Read, read};
use super::store::{hour_of, newest, save, told_in};
use super::value::worth;
use crate::error::Result;
use crate::history::reader::SingleLedgers;
use crate::remote::USER_AGENT;

/// Between two looks at what is missing in this hour.
const PAUSE: Duration = Duration::from_secs(300);
/// After so many contracts in a row without an answer it is time to see whether
/// any server works.
const MOST_UNANSWERED: usize = 3;
const MOST_ASKED_AGAIN: u32 = 3;
/// In dollars. Whoever holds less is read once a day.
const LARGE: i64 = 1000;
/// In one hour, which is time for about ten thousand requests.
const MOST_SMALL: usize = 300;

/// Asks the contracts of the public list what they hold, and what these name.
pub struct Recorder {
  pool: Pool,
  chain: Arc<Servers>,
  ledgers: SingleLedgers,
  client: Client,
  list: Url,
  roles: Roles,
  plan: Option<Plan>,
}

/// What is read in an hour.
struct Plan {
  hour: Timestamp,
  due: Telling,
  /// Those that are not asked again in this hour.
  refused: BTreeSet<[u8; 32]>,
  directory: Directory,
}

impl Recorder {
  pub fn new(pool: Pool, chain: Arc<Servers>, ledgers: SingleLedgers, list: Url) -> Result<Self> {
    Ok(Self {
      pool,
      chain,
      ledgers,
      client: client()?,
      list,
      roles: Roles::new(),
      plan: None,
    })
  }

  /// Runs until the caller drops it. What failed is asked for again after a
  /// pause, for as long as the hour lasts.
  pub async fn keep_recording(&mut self) {
    loop {
      if let Err(error) = self.round().await {
        eprintln!("figures: {error}");
      }
      sleep(PAUSE).await;
    }
  }

  /// One look at what is missing in this hour.
  pub async fn round(&mut self) -> Result<()> {
    let start = Instant::now();
    let hour = hour_of(Timestamp::now());
    let before = self.chain.requests().await;
    self.chain.catch_up().await?;
    let mut plan = self.plan(hour).await?;
    let ended = self.read_all(&mut plan, start, before).await;
    self.plan = Some(plan);
    ended
  }

  async fn read_all(&self, plan: &mut Plan, start: Instant, before: u32) -> Result<()> {
    let told = told_in(&self.pool, plan.hour).await?;
    let missing = plan.due.iter().copied();
    let missing: Telling = missing
      .filter(|(contract, _)| !told.contains(contract) && !plan.refused.contains(contract))
      .collect();
    let (mut saved, mut failed, mut unanswered) = (0_usize, 0_usize, Vec::new());
    for (contract, kind) in missing {
      let figures = match self.told(contract, kind, &mut plan.directory).await {
        Ok(figures) => figures,
        Err(Failure::Contract(reason)) => {
          eprintln!("figures: {}: {reason:?}", Contract(contract));
          failed = failed.saturating_add(1);
          unanswered.clear();
          plan.refused.insert(contract);
          note_asked(&self.pool, contract, Timestamp::now()).await?;
          continue;
        }
        Err(Failure::Servers(error)) => {
          eprintln!("figures: {}: {error}", Contract(contract));
          failed = failed.saturating_add(1);
          unanswered.push(contract);
          if unanswered.len() < MOST_UNANSWERED {
            continue;
          }
          if self.chain.catch_up().await.is_err() {
            break;
          }
          // the servers work, so it is these contracts that they cannot answer for
          for contract in unanswered.drain(..) {
            plan.refused.insert(contract);
            note_asked(&self.pool, contract, Timestamp::now()).await?;
          }
          continue;
        }
      };
      unanswered.clear();
      save(&self.pool, &figures).await?;
      note_asked(&self.pool, contract, figures.taken_at).await?;
      saved = saved.saturating_add(1);
    }
    if saved > 0 {
      self.rate(&plan.directory).await?;
      let seconds = start.elapsed().as_secs();
      let requests = self.chain.requests().await.saturating_sub(before);
      eprintln!(
        "figures: {saved} contracts in {seconds} s with {requests} requests, {failed} failed"
      );
    }
    Ok(())
  }

  async fn told(&self, contract: [u8; 32], kind: Kind, directory: &mut Directory) -> Read<Figures> {
    let figures = |ledger, is_proven, holdings| Figures {
      contract,
      taken_at: Timestamp::now(),
      ledger,
      from_ledger: false,
      is_proven,
      holdings,
    };
    let Some(by) = directory.open(contract) else {
      let (ledger, holdings) = self.vouched(contract, kind, directory).await?;
      return Ok(figures(ledger, true, holdings));
    };
    for _ in 0..=MOST_ASKED_AGAIN {
      let (ledger, mut holdings) = read(&*self.chain, contract, kind).await?;
      directory.settle(&self.chain, &mut holdings).await?;
      let mut programs = self.chain.programs_of(&[contract]).await?;
      let program = programs.remove(&contract);
      let program = program.ok_or_else(|| "it runs no code".to_owned())?;
      // an entry written since then may have had other code when it answered
      if program.since <= ledger {
        let is_proven = directory.is_proven(by, program.code);
        return Ok(figures(ledger, is_proven, holdings));
      }
    }
    Err(Failure::Contract(
      "it changed each time that it was asked".to_owned(),
    ))
  }

  /// What a contract holds that not just anybody could have made.
  async fn vouched(
    &self,
    contract: [u8; 32],
    kind: Kind,
    directory: &mut Directory,
  ) -> Read<(u32, Holdings)> {
    let (mut ledger, mut holdings) = read(&*self.chain, contract, kind).await?;
    directory.settle(&self.chain, &mut holdings).await?;
    for _ in 0..MOST_ASKED_AGAIN {
      let Some(market) = strategy_of(&holdings) else {
        break;
      };
      let (owed, since) = match owed_now(&self.chain, &self.ledgers, market, contract).await {
        Ok(Some(owed)) => owed,
        Ok(None) => break,
        Err(error) => {
          eprintln!("figures: {}: {error}", Contract(contract));
          break;
        }
      };
      if since <= ledger {
        if let Holdings::Vault(vault) = &mut holdings {
          vault.owed = Some(owed);
        }
        break;
      }
      // the market was used in between, so the vault may hold something else
      (ledger, holdings) = read(&*self.chain, contract, kind).await?;
    }
    Ok((ledger, holdings))
  }

  /// What to read in this hour. The list and the code are read once in an
  /// hour; after an error those of the hour before count.
  async fn plan(&mut self, hour: Timestamp) -> Result<Plan> {
    let old = match self.plan.take() {
      Some(plan) if plan.hour == hour => return Ok(plan),
      old => old,
    };
    let (chain, pool) = (&self.chain, &self.pool);
    let found = look_up(chain, &self.client, &self.list, pool, &mut self.roles).await;
    let directory = match (found, old) {
      (Ok(directory), _) => directory,
      (Err(error), Some(old)) => {
        eprintln!("figures: {error}");
        old.directory
      }
      (Err(error), None) => return Err(error),
    };
    let named: Vec<[u8; 32]> = directory
      .named
      .iter()
      .map(|(member, _)| member.contract)
      .collect();
    let newest = newest(pool, &named).await?;
    let read = newest.iter();
    let read = read.map(|figures| (figures.contract, figures.taken_at));
    let worth = worth(pool, &newest, hour).await?;
    let asked = asked(pool).await?;
    let due = due(&directory, &read.collect(), &asked, &worth, hour);
    let all = directory.listed.len().saturating_add(named.len());
    eprintln!(
      "figures: {all} contracts say what they hold, {} are due",
      due.len()
    );
    Ok(Plan {
      hour,
      due,
      refused: BTreeSet::new(),
      directory,
    })
  }

  /// Keeps how large the named contracts are.
  async fn rate(&self, directory: &Directory) -> Result<()> {
    let named = directory.named.iter().map(|(member, _)| member.contract);
    let newest = newest(&self.pool, &named.collect::<Vec<_>>()).await?;
    rate(
      &self.pool,
      &worth(&self.pool, &newest, Timestamp::now()).await?,
    )
    .await
  }
}

/// The listed ones and the large ones every hour, the others once a day, those
/// first that nobody asked for the longest time. Whether they answered does not
/// matter, or those that never do would always come first.
fn due(
  directory: &Directory,
  read: &BTreeMap<[u8; 32], Timestamp>,
  asked: &BTreeMap<[u8; 32], Timestamp>,
  worth: &BTreeMap<[u8; 32], Option<i64>>,
  hour: Timestamp,
) -> Telling {
  let is_large = |contract: &[u8; 32]| worth.get(contract).copied().flatten() >= Some(LARGE);
  let named = directory.named.iter();
  let named = named.map(|(member, kind)| (member.contract, *kind));
  let (large, small): (Telling, Telling) = named.partition(|(contract, _)| is_large(contract));
  let last = |contract: &[u8; 32]| read.get(contract).copied();
  let is_new =
    |contract: &[u8; 32]| last(contract).is_some_and(|last| day_of(last) == day_of(hour));
  let mut small: Telling = small
    .into_iter()
    .filter(|(contract, _)| !is_new(contract))
    .collect();
  small.sort_by_key(|(contract, _)| asked.get(contract).copied());
  small.truncate(MOST_SMALL);
  [directory.listed.clone(), large, small].concat()
}

/// The one that uses the money of a vault.
pub(super) fn strategy_of(holdings: &Holdings) -> Option<[u8; 32]> {
  if let Holdings::Vault(vault) = holdings {
    let strategy = vault.strategy.as_ref()?;
    return Some(Contract::from_string(strategy).ok()?.0);
  }
  None
}

pub(super) fn client() -> Result<Client> {
  let client = Client::builder().user_agent(USER_AGENT);
  Ok(client.timeout(Duration::from_secs(20)).build()?)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::figures::members::Member;

  #[test]
  fn small_ones_are_read_once_a_day_and_large_ones_every_hour() {
    let at = |text: &str| text.parse::<Timestamp>().unwrap();
    let member = |id| Member {
      contract: [id; 32],
      named_by: [1; 32],
      name: None,
      is_open: true,
      is_listed: false,
      most: 0,
    };
    let named = [2, 3, 4, 5, 6].map(|id| (member(id), Kind::Pair));
    let mut directory = Directory::default();
    directory.listed = vec![([1; 32], Kind::Pair)];
    directory.named = named.to_vec();
    let read = BTreeMap::from([
      ([2; 32], at("2026-12-31T00:10:00Z")),
      ([3; 32], at("2026-12-30T09:00:00Z")),
      ([4; 32], at("2026-12-31T00:10:00Z")),
      ([5; 32], at("2026-12-30T08:00:00Z")),
    ]);
    let worth = BTreeMap::from([
      ([2; 32], Some(LARGE)),
      ([4; 32], Some(LARGE - 1)),
      ([5; 32], None),
    ]);
    let asked = read.clone();
    let due = due(
      &directory,
      &read,
      &asked,
      &worth,
      at("2026-12-31T10:00:00Z"),
    );
    let due: Vec<u8> = due.iter().map(|(contract, _)| contract[0]).collect();
    assert_eq!(due, [1, 2, 6, 5, 3]);
  }

  #[test]
  fn those_that_never_answer_do_not_keep_others_waiting() {
    let at = |text: &str| text.parse::<Timestamp>().unwrap();
    let id = |number: usize| {
      let mut id = [0; 32];
      id[..8].copy_from_slice(&number.to_be_bytes());
      id
    };
    let member = |number| Member {
      contract: id(number),
      named_by: [1; 32],
      name: None,
      is_open: true,
      is_listed: false,
      most: 0,
    };
    let mut directory = Directory::default();
    let silent = 0..MOST_SMALL;
    let named = silent.clone().chain([MOST_SMALL]);
    directory.named = named.map(|number| (member(number), Kind::Pair)).collect();
    let waits = id(MOST_SMALL);
    let read = BTreeMap::from([(waits, at("2026-12-30T09:00:00Z"))]);
    let asked = silent.map(|number| (id(number), at("2026-12-31T09:00:00Z")));
    let asked = asked.chain(read.clone()).collect();
    let hour = at("2026-12-31T10:00:00Z");
    let due = due(&directory, &read, &asked, &BTreeMap::new(), hour);
    assert_eq!(due.len(), MOST_SMALL);
    assert_eq!(due[0].0, waits);
  }
}
