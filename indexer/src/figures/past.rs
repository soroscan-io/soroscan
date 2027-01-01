//! Fills in what contracts held at the end of past days, from the public
//! archive of ledgers.
//!
//! A day counts for a contract only when it is known for each of its entries
//! what it held in the last ledger of that day. Vaults that spread their money
//! tell it in their events, and count at the last of these on a day.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use deadpool_postgres::Pool;
use futures_util::stream::{self, StreamExt};
use jiff::Timestamp;
use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;
use stellar_strkey::Contract;
use stellar_xdr::{LedgerCloseMeta, LedgerEntryData, LedgerKey};
use tokio::time::sleep;

use super::archive::read_ledger;
use super::chain::{Servers, instance_key};
use super::directory::{Directory, Roles, look_up};
use super::events::told;
use super::kind::Kind;
use super::model::{Figures, Holdings, Owed, Part, Vault};
use super::moments::{Moments, Step};
use super::owed::Sources;
use super::read::{Failure, Names, Read, read};
use super::record::{client, strategy_of};
use super::store::save;
use super::stored::{Stored, code_of, ways};
use super::trail::{Before, Trail, before};
use crate::error::{Error, Result};
use crate::history::reader::SingleLedgers;
use crate::remote::read_limited;
use crate::run::FIRST_CONTRACT_LEDGER;
use crate::verify::header_entry;

const DAY: i64 = 86_400;
/// In dollars. The past of a smaller contract that is only named is left out.
const LARGE: i64 = 10_000;
const AT_ONCE: usize = 8;
const LIST_PAUSES: [Duration; 3] = [
  Duration::from_secs(2),
  Duration::from_secs(8),
  Duration::from_secs(30),
];
const BETWEEN_QUESTIONS: Duration = Duration::from_millis(350);
/// The archive follows the network by a few seconds.
const BEHIND: u32 = 30;
/// Busy entries are written right after the end of a day.
const FIRST_LEDGERS: u32 = 12;
/// Each round goes one write further back.
const MOST_ROUNDS: u32 = 600;
const ROUNDS_WITHOUT_HINTS: u32 = 3;
/// In seconds after the end of the day.
const HINTS_UNTIL: [i64; 3] = [600, 7200, DAY];
const MOST_LEDGERS_A_DAY: usize = 1500;
const LONGEST_PAGE: usize = 4 << 20;
/// So many changes of its settings are followed back.
const MOST_INSTANCES: u32 = 100;
const EVENTS_TRIED: usize = 12;

/// A contract whose entries are followed.
struct Followed {
  contract: [u8; 32],
  stored: Stored,
  code: [u8; 32],
  is_proven: bool,
  /// The one that moves its money, which is what people call.
  strategy: Option<[u8; 32]>,
  /// Where it stands what it owes to traders.
  sources: Option<Sources>,
  days: u32,
}

impl Followed {
  fn keys(&self) -> impl Iterator<Item = &LedgerKey> {
    let sources = self.sources.iter().flat_map(|sources| &sources.keys);
    self.stored.keys.iter().chain(sources)
  }
}

/// A vault that tells its state in events.
struct Telling {
  contract: [u8; 32],
  names: Names,
  share_decimals: Option<u32>,
  /// As they are now. Their code and their pools do not change.
  parts: Vec<Part>,
  /// Its events after this ledger are of code that is known. None when it runs
  /// other code now.
  proven_after: Option<u32>,
}

/// What was read of one ledger.
struct Page {
  sequence: u32,
  closed_at: i64,
  before: HashMap<LedgerKey, Before>,
}

pub struct Past {
  pool: Pool,
  chain: Servers,
  ledgers: SingleLedgers,
  client: Client,
  list: Url,
  /// Where the transactions of a contract are listed. They only save time:
  /// nothing that is stored depends on them.
  api: Url,
  moments: Moments,
}

#[derive(Deserialize)]
struct Listed {
  transactions: Vec<ListedTransaction>,
}

#[derive(Deserialize)]
struct ListedTransaction {
  ledger: u32,
}

impl Past {
  pub fn new(
    pool: Pool,
    chain: Servers,
    ledgers: SingleLedgers,
    list: Url,
    api: Url,
  ) -> Result<Self> {
    Ok(Self {
      pool,
      chain,
      ledgers,
      client: client()?,
      list,
      api,
      moments: Moments::default(),
    })
  }

  /// The last `days` days that are over, of these contracts, or of all.
  pub async fn fill(&mut self, days: u32, only: &[[u8; 32]]) -> Result<()> {
    self.chain.catch_up().await?;
    let (list, mut roles) = (&self.list, Roles::new());
    let mut directory = look_up(&self.chain, &self.client, list, &self.pool, &mut roles).await?;
    let listed = directory.listed.iter().copied();
    let named = directory.named.iter();
    let named = named.map(|(member, kind)| (member.contract, *kind, member.most >= LARGE));
    let contracts = listed.map(|(contract, kind)| (contract, kind, true));
    let mut contracts: Vec<([u8; 32], Kind, bool)> = contracts.chain(named).collect();
    contracts.retain(|(contract, _, is_large)| {
      if only.is_empty() {
        *is_large
      } else {
        only.contains(contract)
      }
    });
    let mut trail = Trail::default();
    let (mut followed, mut telling) = (Vec::new(), Vec::new());
    for (contract, kind, _) in contracts {
      let name = Contract(contract);
      match self.start(contract, kind, &mut trail, &mut directory).await {
        Ok(Start::Followed(contract)) => followed.push(*contract),
        Ok(Start::Telling(vault)) => telling.push(vault),
        Err(Failure::Contract(reason)) => eprintln!("past: {name}: left out, {reason:?}"),
        Err(Failure::Servers(error)) => return Err(error),
      }
    }
    eprintln!(
      "past: {} contracts by their entries, {} by their events",
      followed.len(),
      telling.len()
    );
    let today = Timestamp::now()
      .as_second()
      .div_euclid(DAY)
      .saturating_mul(DAY);
    self.know_the_ends().await?;
    let mut behind = 0;
    for back in 0..i64::from(days) {
      let end = today.saturating_sub(back.saturating_mul(DAY));
      let (ledger, closed_at) = self.last_before(end).await?;
      self.follow(&mut trail, &followed, ledger, end).await?;
      let mut saved = 0_usize;
      let mut left = Vec::new();
      for mut contract in followed {
        match held_at(&trail, &contract, ledger) {
          Day::Held(mut holdings) => {
            if let (Holdings::Vault(vault), Some(sources)) = (&mut holdings, &contract.sources) {
              vault.owed = self.owed(&trail, sources, ledger).await?;
            }
            self
              .keep(
                contract.contract,
                ledger,
                closed_at,
                contract.is_proven,
                holdings,
              )
              .await?;
            contract.days = contract.days.saturating_add(1);
            saved = saved.saturating_add(1);
            left.push(contract);
          }
          Day::Unknown => left.push(contract),
          Day::Over(reason) => {
            let (name, days) = (Contract(contract.contract), contract.days);
            eprintln!("past: {name}: {days} days, {reason}");
          }
        }
      }
      followed = left;
      behind = back;
      let time = Timestamp::from_second(closed_at).unwrap_or_default();
      eprintln!("past: {time}: {saved} of {} contracts", followed.len());
      if followed.is_empty() {
        break;
      }
    }
    for contract in &followed {
      let name = Contract(contract.contract);
      eprintln!(
        "past: {name}: {} of {} days",
        contract.days,
        behind.saturating_add(1)
      );
    }
    for vault in &telling {
      let days = self.listen(vault, today, days).await?;
      eprintln!(
        "past: {}: {days} days with events",
        Contract(vault.contract)
      );
    }
    Ok(())
  }

  async fn start(
    &self,
    contract: [u8; 32],
    kind: Kind,
    trail: &mut Trail,
    directory: &mut Directory,
  ) -> Read<Start> {
    let (_, mut told) = read(&self.chain, contract, kind).await?;
    directory.settle(&self.chain, &mut told).await?;
    if let Holdings::Vault(vault) = &told
      && vault.idle.is_some()
    {
      let mut vault = telling(contract, vault);
      vault.proven_after = match directory.open(contract) {
        Some(by) => self.proven_after(contract, by, directory).await?,
        None => Some(0),
      };
      return Ok(Start::Telling(vault));
    }
    for stored in ways(contract, &told)? {
      let entries = self.chain.entries(&stored.keys).await?;
      // somebody may have used it in between, so the contract is asked again
      let (_, told) = read(&self.chain, contract, kind).await?;
      let mut by_key: HashMap<LedgerKey, (LedgerEntryData, u32)> = HashMap::new();
      for (entry, since) in entries {
        by_key.insert(entry.to_key(), (entry, since));
      }
      let now = stored.keys.iter().map(|key| by_key.get(key).cloned());
      let now: Vec<Option<(LedgerEntryData, u32)>> = now.collect();
      let entries = now
        .iter()
        .map(|now| now.as_ref().map(|(entry, _)| entry.clone()));
      let entries: Vec<Option<LedgerEntryData>> = entries.collect();
      let code = code_of(entries.first().and_then(Option::as_ref));
      let Some(code) = code.filter(|_| stored.is_right(&entries, &told)) else {
        continue;
      };
      for (key, now) in stored.keys.iter().zip(now) {
        let now = now.map_or(Before::Unknown, |(value, since)| Before::Held {
          value: Box::new(value),
          since,
        });
        trail.start(key.clone(), now);
      }
      let strategy = strategy_of(&told);
      let sources = match strategy {
        Some(market) => self.sources(market, contract, trail).await?,
        None => None,
      };
      return Ok(Start::Followed(Box::new(Followed {
        contract,
        stored,
        code,
        is_proven: directory
          .open(contract)
          .is_none_or(|by| directory.is_proven(by, code)),
        strategy,
        sources,
        days: 0,
      })));
    }
    Err(Failure::Contract(
      "its entries do not give what it says".to_owned(),
    ))
  }

  async fn proven_after(
    &self,
    contract: [u8; 32],
    by: [u8; 32],
    directory: &Directory,
  ) -> Result<Option<u32>> {
    let key = instance_key(contract);
    let entries = self.chain.entries(std::slice::from_ref(&key)).await?;
    let is_proven = |code| directory.is_proven(by, code);
    unchanged_after(&self.ledgers, &key, entries.into_iter().next(), is_proven).await
  }

  async fn sources(
    &self,
    market: [u8; 32],
    vault: [u8; 32],
    trail: &mut Trail,
  ) -> Read<Option<Sources>> {
    let instance = self.chain.entries(&[instance_key(market)]).await?;
    let Some((instance, _)) = instance.first() else {
      return Ok(None);
    };
    let Some(sources) = Sources::of(market, vault, instance)? else {
      return Ok(None);
    };
    for (value, since) in self.chain.entries(&sources.keys).await? {
      let key = value.to_key();
      let value = Box::new(value);
      trail.start(key, Before::Held { value, since });
    }
    Ok(Some(sources))
  }

  /// None when it cannot be known, which does not spoil the rest of a day.
  async fn owed(&self, trail: &Trail, sources: &Sources, ledger: u32) -> Result<Option<Owed>> {
    let mut written = 0;
    let [_, data, _, _] = &sources.keys;
    let mut entries = Vec::with_capacity(sources.keys.len());
    for key in &sources.keys {
      let Before::Held { value, since } = trail.at(key, ledger) else {
        return Ok(None);
      };
      if key == data {
        written = since;
      }
      entries.push(Some(*value));
    }
    match sources.terms(&entries) {
      Ok(Some(terms)) => sources.owed(&self.ledgers, &terms, written).await,
      Ok(None) => Ok(None),
      Err(reason) => {
        eprintln!("past: ledger {ledger}: {reason}");
        Ok(None)
      }
    }
  }

  async fn know_the_ends(&mut self) -> Result<()> {
    let newest = self.chain.newest().await.saturating_sub(BEHIND);
    for ledger in [FIRST_CONTRACT_LEDGER, newest] {
      let page = self.read(ledger, Arc::default()).await?;
      self.moments.learn(ledger, page.closed_at);
    }
    Ok(())
  }

  async fn last_before(&mut self, time: i64) -> Result<(u32, i64)> {
    for step in 0..u32::MAX {
      match self.moments.last_before(time, step) {
        Step::Found { ledger, closed_at } => return Ok((ledger, closed_at)),
        Step::Ask(ledger) => {
          let page = self.read(ledger, Arc::default()).await?;
          self.moments.learn(ledger, page.closed_at);
        }
        Step::Outside => break,
      }
    }
    Err(Error::Unexpected(format!("no ledger closed before {time}")))
  }

  /// Reads ledgers after `ledger` until it is known what every entry held when
  /// it closed. Every round reads at least one write that is further back.
  async fn follow(
    &mut self,
    trail: &mut Trail,
    followed: &[Followed],
    ledger: u32,
    end: i64,
  ) -> Result<()> {
    let keys = followed.iter().flat_map(Followed::keys);
    let wanted: Arc<HashSet<LedgerKey>> = Arc::new(keys.cloned().collect());
    let first = ledger.saturating_add(1);
    let mut next: BTreeSet<u32> = (first..first.saturating_add(FIRST_LEDGERS)).collect();
    let mut done = BTreeSet::new();
    let mut hints: HashMap<[u8; 32], BTreeSet<u32>> = HashMap::new();
    for round in 0..MOST_ROUNDS {
      let pages = self.read_all(&next, &wanted).await?;
      done.extend(next);
      for page in pages {
        self.moments.learn(page.sequence, page.closed_at);
        trail.apply(page.sequence, page.before);
      }
      next = BTreeSet::new();
      for contract in followed {
        let open = contract.keys();
        let open: BTreeSet<u32> = open.filter_map(|key| trail.open(key, ledger)).collect();
        let Some(newest) = open.last() else {
          continue;
        };
        if round >= ROUNDS_WITHOUT_HINTS {
          let known = hints.remove(&contract.contract);
          let found = match known {
            Some(found) => found,
            None => self.hints_of(contract, end, ledger, *newest).await,
          };
          let useful = found.iter().copied();
          let useful = useful.filter(|hint| hint < newest && !done.contains(hint));
          next.extend(useful.take(2));
          hints.insert(contract.contract, found);
        }
        next.extend(open);
      }
      next.retain(|sequence| !done.contains(sequence));
      if next.is_empty() || done.len() > MOST_LEDGERS_A_DAY {
        break;
      }
    }
    Ok(())
  }

  async fn hints_of(
    &self,
    contract: &Followed,
    end: i64,
    ledger: u32,
    newest: u32,
  ) -> BTreeSet<u32> {
    let mut found = self.hints(contract.contract, end, ledger, newest).await;
    if let Some(strategy) = contract.strategy {
      found.extend(self.hints(strategy, end, ledger, newest).await);
    }
    found
  }

  /// Ledgers soon after `ledger` that may write entries of the contract.
  async fn hints(&self, contract: [u8; 32], end: i64, ledger: u32, newest: u32) -> BTreeSet<u32> {
    for after in HINTS_UNTIL {
      let found = self.listed(contract, end.saturating_add(after)).await;
      let found = found.into_iter();
      let found = found.filter(|hint| *hint > ledger && *hint < newest);
      let found: BTreeSet<u32> = found.collect();
      if !found.is_empty() {
        return found;
      }
    }
    BTreeSet::new()
  }

  /// The ledgers of the last transactions of a contract before a time.
  async fn listed(&self, contract: [u8; 32], until: i64) -> BTreeSet<u32> {
    let mut found = BTreeSet::new();
    let Ok(until) = Timestamp::from_second(until) else {
      return found;
    };
    let base = self.api.as_str().trim_end_matches('/');
    let contract = Contract(contract);
    for list in ["accounts", "contracts"] {
      let url = format!("{base}/{list}/{contract}/transactions?limit=50&to={until}");
      let mut answer = self.page(&url).await;
      for pause in LIST_PAUSES {
        if answer.is_ok() {
          break;
        }
        sleep(pause).await;
        answer = self.page(&url).await;
      }
      match answer {
        Ok(page) => found.extend(page.transactions.iter().map(|listed| listed.ledger)),
        Err(error) => eprintln!("past: list of {contract}: {error}"),
      }
    }
    found
  }

  async fn page(&self, url: &str) -> Result<Listed> {
    sleep(BETWEEN_QUESTIONS).await;
    let response = self.client.get(url).send().await?;
    if response.status() != StatusCode::OK {
      let reason = format!("answered {}", response.status());
      return Err(Error::Unexpected(reason));
    }
    let body = read_limited(response, LONGEST_PAGE).await?;
    let body = body.ok_or_else(|| Error::Unexpected("too large".to_owned()))?;
    Ok(serde_json::from_slice(&body)?)
  }

  async fn read_all(
    &self,
    sequences: &BTreeSet<u32>,
    wanted: &Arc<HashSet<LedgerKey>>,
  ) -> Result<Vec<Page>> {
    let pages = stream::iter(sequences.iter().copied());
    let pages = pages.map(|sequence| self.read(sequence, Arc::clone(wanted)));
    let pages: Vec<Result<Page>> = pages.buffer_unordered(AT_ONCE).collect().await;
    pages.into_iter().collect()
  }

  async fn read(&self, sequence: u32, wanted: Arc<HashSet<LedgerKey>>) -> Result<Page> {
    let read = move |ledger: &LedgerCloseMeta| {
      let closed_at = header_entry(ledger).header.scp_value.close_time.0;
      Ok(Page {
        sequence,
        closed_at: i64::try_from(closed_at).unwrap_or(i64::MAX),
        before: if wanted.is_empty() {
          HashMap::new()
        } else {
          before(sequence, ledger, &wanted)?
        },
      })
    };
    read_ledger(&self.ledgers, sequence, read).await
  }

  async fn keep(
    &self,
    contract: [u8; 32],
    ledger: u32,
    closed_at: i64,
    is_proven: bool,
    holdings: Holdings,
  ) -> Result<()> {
    let taken_at = Timestamp::from_second(closed_at);
    let figures = Figures {
      contract,
      taken_at: taken_at.map_err(|error| Error::Unexpected(error.to_string()))?,
      ledger,
      from_ledger: true,
      is_proven,
      holdings,
    };
    save(&self.pool, &figures).await
  }

  /// The last event of every day on which there was one.
  async fn listen(&self, vault: &Telling, today: i64, days: u32) -> Result<u32> {
    let oldest = today.saturating_sub(i64::from(days).saturating_mul(DAY));
    let mut end = today;
    let mut found = 0_u32;
    // `end` moves back by a day or more each time
    while end > oldest {
      let ledgers = self.listed(vault.contract, end.saturating_sub(1)).await;
      if ledgers.is_empty() {
        break;
      }
      let mut before = end.saturating_sub(DAY);
      for ledger in ledgers.into_iter().rev().take(EVENTS_TRIED) {
        let (contract, names) = (vault.contract, vault.names.clone());
        let decimals = vault.share_decimals;
        let read = move |meta: &LedgerCloseMeta| {
          let closed_at = header_entry(meta).header.scp_value.close_time.0;
          let closed_at = i64::try_from(closed_at).unwrap_or(i64::MAX);
          let told = told(ledger, meta, contract, &names, decimals);
          Ok((closed_at, told))
        };
        let (closed_at, told) = read_ledger(&self.ledgers, ledger, read).await?;
        before = before.min(closed_at.div_euclid(DAY).saturating_mul(DAY));
        match told {
          Ok(Some(mut told)) if closed_at >= oldest && closed_at < end => {
            for part in &mut told.parts {
              let now = vault.parts.iter().find(|now| now.contract == part.contract);
              if let Some(now) = now {
                (part.lent_to, part.is_known) = (now.lent_to.clone(), now.is_known);
              }
            }
            let is_proven = vault.proven_after.is_some_and(|after| ledger > after);
            self
              .keep(
                contract,
                ledger,
                closed_at,
                is_proven,
                Holdings::Vault(told),
              )
              .await?;
            found = found.saturating_add(1);
            break;
          }
          Ok(_) => {}
          Err(error) => eprintln!("past: {error}"),
        }
      }
      end = before;
    }
    Ok(found)
  }
}

/// The ledger after which an instance, which is `entry` now, had nothing but
/// code that is proven. Each step goes to the write before, and there is a limit.
async fn unchanged_after(
  ledgers: &SingleLedgers,
  key: &LedgerKey,
  mut entry: Option<(LedgerEntryData, u32)>,
  is_proven: impl Fn([u8; 32]) -> bool,
) -> Result<Option<u32>> {
  let wanted = HashSet::from([key.clone()]);
  let mut proven = None;
  for _ in 0..MOST_INSTANCES {
    let Some((value, since)) = entry else {
      break;
    };
    if !code_of(Some(&value)).is_some_and(&is_proven) {
      break;
    }
    proven = Some(since);
    let wanted = wanted.clone();
    let read = move |ledger: &LedgerCloseMeta| before(since, ledger, &wanted);
    let mut found = read_ledger(ledgers, since, read).await?;
    entry = match found.remove(key) {
      Some(Before::Held { value, since }) => Some((*value, since)),
      Some(Before::Nothing | Before::Unknown) | None => None,
    };
  }
  Ok(proven)
}

enum Start {
  Followed(Box<Followed>),
  Telling(Telling),
}

#[derive(Debug, PartialEq, Eq)]
enum Day {
  Held(Holdings),
  /// Its entries changed too often to be followed.
  Unknown,
  /// Nothing older can be known.
  Over(String),
}

fn held_at(trail: &Trail, followed: &Followed, ledger: u32) -> Day {
  let keys = &followed.stored.keys;
  if keys.iter().any(|key| trail.open(key, ledger).is_some()) {
    return Day::Unknown;
  }
  let mut entries = Vec::with_capacity(keys.len());
  for key in keys {
    match trail.at(key, ledger) {
      Before::Held { value, .. } => entries.push(Some(*value)),
      Before::Nothing => entries.push(None),
      Before::Unknown => return Day::Over("the ledgers do not say more".to_owned()),
    }
  }
  let code = code_of(entries.first().and_then(Option::as_ref));
  if code != Some(followed.code) {
    let reason = match code {
      Some(_) => "it ran other code before",
      None => "it did not exist before",
    };
    return Day::Over(reason.to_owned());
  }
  match followed.stored.read(&entries) {
    Ok(holdings) => Day::Held(holdings),
    Err(reason) => Day::Over(reason),
  }
}

fn telling(contract: [u8; 32], vault: &Vault) -> Telling {
  let names = vault.parts.iter();
  Telling {
    contract,
    names: names
      .map(|part| (part.contract.clone(), part.name.clone()))
      .collect(),
    share_decimals: vault.share_decimals,
    parts: vault.parts.clone(),
    proven_after: None,
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::figures::model::{Amount, Lending, Pool, Reserve};
  use crate::figures::values::made::{address, instance, int};
  use crate::figures::values::variant;
  use crate::history::reader::Lake;
  use std::cell::Cell;
  use stellar_xdr::{LedgerEntryChange, ScVal, TransactionMeta};

  const OWN: [u8; 32] = [1; 32];
  const CODE: [u8; 32] = [9; 32];

  fn contract(id: u8) -> String {
    format!("{}", Contract([id; 32]))
  }

  fn pool(amount: i128) -> Holdings {
    let held = |id, amount| super::super::model::Held {
      asset: contract(id),
      amount: Amount::new(amount).unwrap(),
    };
    Holdings::Pool(Pool {
      tokens: vec![held(2, amount), held(3, 8)],
    })
  }

  fn kept(amount: i128, since: u32) -> Before {
    let names = ["TokenA", "ReserveA", "TokenB", "ReserveB"].map(|name| variant(name).unwrap());
    let values = [address(2), int(amount), address(3), int(8)];
    let entries: Vec<(ScVal, ScVal)> = names.into_iter().zip(values).collect();
    let LedgerKey::ContractData(key) = instance_key(OWN) else {
      panic!("another key");
    };
    let entry = stellar_xdr::ContractDataEntry {
      ext: stellar_xdr::ExtensionPoint::V0,
      contract: key.contract,
      key: key.key,
      durability: key.durability,
      val: instance(&entries),
    };
    Before::Held {
      value: Box::new(LedgerEntryData::ContractData(entry)),
      since,
    }
  }

  fn followed(code: [u8; 32]) -> Followed {
    Followed {
      contract: OWN,
      stored: ways(OWN, &pool(7)).unwrap().remove(0),
      code,
      is_proven: true,
      strategy: None,
      sources: None,
      days: 0,
    }
  }

  fn trail(now: Before) -> Trail {
    let mut trail = Trail::default();
    trail.start(instance_key(OWN), now);
    trail
  }

  #[test]
  fn a_day_counts_only_when_it_is_known_what_the_entries_held() {
    let mut trail = trail(kept(7, 100));
    let pool_of = followed(CODE);
    assert_eq!(held_at(&trail, &pool_of, 100), Day::Held(pool(7)));
    assert_eq!(held_at(&trail, &pool_of, 99), Day::Unknown);
    let earlier = |before| HashMap::from([(instance_key(OWN), before)]);
    trail.apply(100, earlier(kept(5, 50)));
    assert_eq!(held_at(&trail, &pool_of, 99), Day::Held(pool(5)));
    assert_eq!(held_at(&trail, &pool_of, 49), Day::Unknown);
    trail.apply(50, earlier(Before::Nothing));
    let over = held_at(&trail, &pool_of, 49);
    assert_eq!(over, Day::Over("it did not exist before".to_owned()));
  }

  #[test]
  fn figures_of_other_code_are_not_read() {
    let trail = trail(kept(7, 100));
    let over = held_at(&trail, &followed([8; 32]), 100);
    assert_eq!(over, Day::Over("it ran other code before".to_owned()));
  }

  #[test]
  fn what_a_ledger_does_not_say_ends_the_past() {
    let trail = trail(Before::Unknown);
    let over = held_at(&trail, &followed(CODE), 100);
    assert_eq!(over, Day::Over("the ledgers do not say more".to_owned()));
  }

  #[tokio::test]
  async fn events_prove_something_only_since_the_code_is_known() {
    const LAST: u32 = 65_633_434;
    let instance = crate::lake::fixture(LAST);
    let left = crate::extract::transactions(&instance)
      .into_iter()
      .find_map(|(_, meta)| {
        let TransactionMeta::V4(meta) = meta else {
          panic!("another shape");
        };
        let mut changes = meta.operations.iter().flat_map(|one| one.changes.iter());
        changes.find_map(|change| {
          let LedgerEntryChange::Updated(entry) = change else {
            return None;
          };
          code_of(Some(&entry.data)).map(|_| entry.data.clone())
        })
      });
    let now = left.unwrap();
    let key = now.to_key();
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
    let ledgers = SingleLedgers::new(Lake::Folder(folder.into())).unwrap();
    let after = async |known: u32| {
      let left = Cell::new(known);
      let is_proven = |_| left.replace(left.get().saturating_sub(1)) > 0;
      let entry = Some((now.clone(), LAST));
      unchanged_after(&ledgers, &key, entry, is_proven)
        .await
        .unwrap()
    };
    assert_eq!(after(0).await, None);
    assert_eq!(after(1).await, Some(LAST));
    assert!(after(2).await.is_some_and(|since| since < LAST));
  }

  #[test]
  fn only_a_vault_has_a_strategy() {
    let reserves = Vec::<Reserve>::new();
    assert_eq!(strategy_of(&Holdings::Lending(Lending { reserves })), None);
    let vault = |strategy| {
      Holdings::Vault(Vault {
        asset: None,
        total: Amount::new(0).unwrap(),
        shares: Amount::new(0).unwrap(),
        share_decimals: None,
        strategy,
        parts: Vec::new(),
        idle: None,
        owed: None,
      })
    };
    assert_eq!(strategy_of(&vault(Some(contract(5)))), Some([5; 32]));
    assert_eq!(strategy_of(&vault(None)), None);
  }
}
