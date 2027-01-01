use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Duration;

use deadpool_postgres::Pool;
use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use reqwest::{Client, Url};
use stellar_strkey::Contract;
use stellar_xdr::{ContractExecutable, LedgerEntryData, ScAddress, ScVal};
use tokio::time::sleep;

use super::rule::{Candle, DAY, HOUR, Price, Traded, price_at, week_before};
use super::store::{looked_at, save};
use super::{Asset, Exchange};
use crate::error::{Error, Result};
use crate::figures::chain::{Servers, instance_key};
use crate::figures::record::client;
use crate::figures::store::{hour_of, known, newest};
use crate::figures::values::field;
use crate::pages::list::List;

const PAUSE: Duration = Duration::from_secs(300);
/// So many past days of a token at once, or the others would wait for long.
const MOST_DAYS: usize = 30;
const TOKENS_AT_ONCE: usize = 100;

/// Tokens that many people hold, by the address that really issues them.
const WELL_KNOWN: [(&str, &str); 9] = [
  (
    "USDC",
    "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  ),
  (
    "EURC",
    "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2",
  ),
  (
    "PYUSD",
    "GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5",
  ),
  (
    "yXLM",
    "GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55",
  ),
  (
    "AQUA",
    "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
  ),
  (
    "SHX",
    "GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH",
  ),
  (
    "yUSDC",
    "GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF",
  ),
  (
    "yBTC",
    "GBUVRNH4RW4VLHP4C5MOF46RRIRZLAVHYGX45MVSTKA2F6TMR7E7L6NW",
  ),
  (
    "yETH",
    "GDYQNEF2UWTK4L6HITMT53MZ6F5QWO3Q4UVE6SCGC4OMEQIZQQDERQFD",
  ),
];

/// The only side on which these are traded a lot.
const FOR_USDC: [&str; 1] = ["EURC"];
const FOR_XLM: [&str; 4] = ["PYUSD", "yXLM", "AQUA", "SHX"];

/// Keeps what the tokens cost that contracts hold, for each day from which
/// there are figures.
pub struct Keeper {
  pool: Pool,
  chain: Arc<Servers>,
  exchange: Exchange,
  client: Client,
  list: Url,
  /// By the contract of a token, None for one that is not of the exchange.
  assets: HashMap<[u8; 32], Option<Asset>>,
}

/// A token and the days for which nobody has looked for its price.
type Due = ([u8; 32], Asset, Vec<Date>);

/// What was traded for XLM and what XLM was traded for, while one round lasts.
type Seen = HashMap<(i64, i64), Vec<Candle>>;

impl Keeper {
  pub fn new(pool: Pool, chain: Arc<Servers>, exchange: Exchange, list: Url) -> Result<Self> {
    Ok(Self {
      pool,
      chain,
      exchange,
      client: client()?,
      list,
      assets: HashMap::new(),
    })
  }

  /// Runs until the caller drops it.
  pub async fn keep_up(&mut self) {
    loop {
      if let Err(error) = self.round().await {
        eprintln!("prices: {error}");
      }
      sleep(PAUSE).await;
    }
  }

  async fn round(&mut self) -> Result<()> {
    let since = self.tokens().await?;
    self.learn(since.keys().copied()).await?;
    let now = Timestamp::now();
    let mut due = Vec::new();
    for (token, since) in since {
      let Some(Some(asset)) = self.assets.get(&token) else {
        continue;
      };
      let days = days_due(day_of(since), now, &looked_at(&self.pool, token).await?);
      due.push((token, asset.clone(), days));
    }
    if due.iter().all(|(_, _, days)| days.is_empty()) {
      return Ok(());
    }
    let list = List::fetch(&self.client, &self.list).await?;
    due.retain(|(_, asset, _)| is_trusted(asset, &list));
    let (mut kept, mut seen) = (0_usize, Seen::new());
    let today = day_of(now);
    for (token, asset, run) in in_turn(&due, today) {
      match self.look(token, asset, &run, now, &mut seen).await {
        Ok(()) => kept = kept.saturating_add(run.len()),
        Err(error) => eprintln!("prices: {}: {error}", asset.code),
      }
    }
    if kept > 0 {
      let tokens = due.len();
      eprintln!("prices: {kept} days of {tokens} tokens");
    }
    Ok(())
  }

  /// The tokens that contracts hold now, and since when there are figures of
  /// one of these contracts.
  async fn tokens(&self) -> Result<BTreeMap<[u8; 32], Timestamp>> {
    let known: BTreeMap<[u8; 32], Timestamp> = known(&self.pool).await?.into_iter().collect();
    let contracts: Vec<[u8; 32]> = known.keys().copied().collect();
    let mut tokens: BTreeMap<[u8; 32], Timestamp> = BTreeMap::new();
    for figures in newest(&self.pool, &contracts).await? {
      let Some(since) = known.get(&figures.contract) else {
        continue;
      };
      for token in figures.holdings.assets() {
        if let Ok(token) = Contract::from_string(token) {
          let first = tokens.entry(token.0).or_insert(*since);
          *first = (*first).min(*since);
        }
      }
    }
    Ok(tokens)
  }

  async fn learn(&mut self, tokens: impl Iterator<Item = [u8; 32]>) -> Result<()> {
    let new = tokens.filter(|token| !self.assets.contains_key(token));
    let new: Vec<[u8; 32]> = new.collect();
    for some in new.chunks(TOKENS_AT_ONCE) {
      let keys: Vec<_> = some.iter().map(|token| instance_key(*token)).collect();
      for (entry, _) in self.chain.entries(&keys).await? {
        if let LedgerEntryData::ContractData(data) = &entry
          && let ScAddress::Contract(id) = &data.contract
        {
          self.assets.insert(id.0.0, asset_of(&data.val));
        }
      }
    }
    Ok(())
  }

  /// Finds the prices of days that follow each other.
  async fn look(
    &self,
    token: [u8; 32],
    asset: &Asset,
    days: &[Date],
    now: Timestamp,
    seen: &mut Seen,
  ) -> Result<()> {
    let end = |day: Date| end_of(day).map(|end| end.min(now.as_second()));
    let ends = days.iter().map(|day| Ok((*day, end(*day)?)));
    let ends: Vec<(Date, i64)> = ends.collect::<Result<_>>()?;
    let (Some((_, first)), Some((_, last))) = (ends.first(), ends.last()) else {
      return Ok(());
    };
    let (start, end) = (week_before(*first), full_hour(*last));
    let (mut for_usdc, mut for_xlm) = (Vec::new(), Vec::new());
    let (usdc, native) = (Asset::usdc(), Asset::native());
    if *asset != usdc && !seen.contains_key(&(start, end)) {
      let xlm = self.exchange.candles(&native, &usdc, start, end).await?;
      seen.insert((start, end), xlm);
    }
    let xlm = seen.get(&(start, end)).map_or(&[][..], Vec::as_slice);
    if *asset == native {
      for_usdc = xlm.to_vec();
    } else if *asset != usdc {
      let is_one_of = |codes: &[&str]| is_well_known(asset) && codes.contains(&asset.code.as_str());
      if !is_one_of(&FOR_XLM) {
        for_usdc = self.exchange.candles(asset, &usdc, start, end).await?;
      }
      if !is_one_of(&FOR_USDC) {
        for_xlm = self.exchange.candles(asset, &native, start, end).await?;
      }
    }
    for (day, end) in ends {
      let traded = Traded {
        for_usdc: &for_usdc,
        for_xlm: &for_xlm,
        xlm,
      };
      let price = if *asset == usdc {
        Some(Price::ONE)
      } else {
        price_at(end, traded)
      };
      save(&self.pool, token, day, now, price).await?;
    }
    Ok(())
  }
}

fn is_well_known(asset: &Asset) -> bool {
  let Some(issuer) = &asset.issuer else {
    return true;
  };
  WELL_KNOWN.contains(&(asset.code.as_str(), issuer.as_str()))
}

fn is_trusted(asset: &Asset, list: &List) -> bool {
  let issuer = asset.issuer.as_ref();
  is_well_known(asset) || issuer.is_some_and(|issuer| list.names.contains_key(issuer))
}

/// The token behind a contract that the network itself made for it. The name
/// of any other contract is its own word.
fn asset_of(instance: &ScVal) -> Option<Asset> {
  let ScVal::ContractInstance(instance) = instance else {
    return None;
  };
  if !matches!(instance.executable, ContractExecutable::StellarAsset) {
    return None;
  }
  let mut entries = instance.storage.iter().flat_map(|storage| storage.iter());
  let is_metadata =
    |key: &ScVal| matches!(key, ScVal::Symbol(key) if key.0.as_slice() == b"METADATA");
  let entry = entries.find(|entry| is_metadata(&entry.key))?;
  let ScVal::String(name) = field(&entry.val, "name").ok()? else {
    return None;
  };
  let name = std::str::from_utf8(name.0.as_slice()).ok()?;
  if name == "native" {
    return Some(Asset::native());
  }
  let (code, issuer) = name.split_once(':')?;
  Some(Asset::new(code, issuer))
}

pub(in crate::figures) fn day_of(time: Timestamp) -> Date {
  time.to_zoned(TimeZone::UTC).date()
}

/// The second at which the next day starts.
fn end_of(day: Date) -> Result<i64> {
  let failed = |_| Error::Unexpected(format!("no day follows {day}"));
  let start = day.to_zoned(TimeZone::UTC).map_err(failed)?;
  Ok(start.timestamp().as_second().saturating_add(DAY))
}

fn full_hour(second: i64) -> i64 {
  let into = second.rem_euclid(HOUR);
  if into == 0 {
    return second;
  }
  second.saturating_sub(into).saturating_add(HOUR)
}

/// Today once an hour, and each day before that was not looked at after its
/// end: the newest of them, in order.
fn days_due(first: Date, now: Timestamp, looked_at: &BTreeMap<Date, Timestamp>) -> Vec<Date> {
  let today = day_of(now);
  let is_done = |day: Date| {
    let Some(looked_at) = looked_at.get(&day) else {
      return false;
    };
    let since = if day == today {
      hour_of(now).as_second()
    } else {
      end_of(day).unwrap_or(i64::MAX)
    };
    looked_at.as_second() >= since
  };
  let mut due = Vec::new();
  let mut day = today;
  // goes back one day each time
  while day >= first && due.len() <= MOST_DAYS {
    if !is_done(day) {
      due.push(day);
    }
    let Ok(before) = day.checked_sub(1.day()) else {
      break;
    };
    day = before;
  }
  due.reverse();
  due
}

/// What everybody looks at first comes before the past. Digital dollars come
/// before all others with their past: they need no request, and without them
/// most contracts would have no value while the rest is looked up.
fn in_turn(due: &[Due], today: Date) -> Vec<([u8; 32], &Asset, Vec<Date>)> {
  let usdc = Asset::usdc();
  let turn = |asset: &Asset, day: Date| (*asset != usdc, *asset != usdc && day < today);
  let mut turns = Vec::new();
  for wanted in [(false, false), (true, false), (true, true)] {
    for (token, asset, days) in due {
      let days = days.iter().copied();
      let days = days.filter(|day| turn(asset, *day) == wanted).collect();
      turns.extend(runs(days).into_iter().map(|run| (*token, asset, run)));
    }
  }
  turns
}

/// Days in order, divided where one is missing.
fn runs(days: Vec<Date>) -> Vec<Vec<Date>> {
  let mut runs: Vec<Vec<Date>> = Vec::new();
  for day in days {
    let before = day.checked_sub(1.day()).ok();
    match runs.last_mut() {
      Some(run) if run.last().copied() == before => run.push(day),
      _ => runs.push(vec![day]),
    }
  }
  runs
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::figures::values::made::{record, text};
  use jiff::civil::date;
  use stellar_xdr::{Hash, ScContractInstance, ScMap, ScMapEntry};

  fn at(text: &str) -> Timestamp {
    text.parse().unwrap()
  }

  #[test]
  fn days_are_looked_at_until_they_are_over() {
    let now = at("2026-12-31T10:20:00Z");
    let first = date(2026, 12, 28);
    let days = |looked_at: &[(i8, &str)]| {
      let looked_at = looked_at.iter();
      let looked_at = looked_at.map(|(day, time)| (date(2026, 12, *day), at(time)));
      let due = days_due(first, now, &looked_at.collect());
      due.iter().map(|day| day.day()).collect::<Vec<i8>>()
    };
    assert_eq!(days(&[]), [28, 29, 30, 31]);
    let looked = [
      (28, "2026-12-29T00:00:00Z"),
      (29, "2026-12-29T23:59:00Z"),
      (30, "2026-12-31T05:00:00Z"),
      (31, "2026-12-31T10:00:00Z"),
    ];
    assert_eq!(days(&looked), [29]);
    assert_eq!(days(&[(31, "2026-12-31T09:59:59Z")]), [28, 29, 30, 31]);
    let all = days_due(date(2026, 1, 1), now, &BTreeMap::new());
    assert_eq!(all.len(), MOST_DAYS + 1);
    assert_eq!(all.last(), Some(&date(2026, 12, 31)));
  }

  #[test]
  fn digital_dollars_do_not_wait_for_the_others() {
    let days = || (28..=31).map(|day| date(2026, 12, day)).collect::<Vec<_>>();
    let due = [
      ([1; 32], Asset::native(), days()),
      ([2; 32], Asset::usdc(), days()),
    ];
    let turns = in_turn(&due, date(2026, 12, 31));
    let turns = turns.iter().map(|(token, _, run)| (token[0], run.len()));
    assert_eq!(turns.collect::<Vec<_>>(), [(2, 4), (1, 1), (1, 3)]);
  }

  #[test]
  fn days_are_divided_where_one_is_missing() {
    let day = |day| date(2026, 12, day);
    let found = runs(vec![day(1), day(2), day(4)]);
    assert_eq!(found, [vec![day(1), day(2)], vec![day(4)]]);
    assert!(runs(Vec::new()).is_empty());
  }

  fn token(executable: ContractExecutable, name: &str) -> ScVal {
    let entry = ScMapEntry {
      key: ScVal::Symbol("METADATA".try_into().unwrap()),
      val: record(&[("name", text(name))]),
    };
    ScVal::ContractInstance(ScContractInstance {
      executable,
      storage: Some(ScMap(vec![entry].try_into().unwrap())),
    })
  }

  #[test]
  fn only_the_network_says_which_token_a_contract_is() {
    let usdc = Asset::usdc();
    let name = format!("USDC:{}", usdc.issuer.clone().unwrap());
    let own = token(ContractExecutable::StellarAsset, &name);
    assert_eq!(asset_of(&own), Some(usdc));
    let native = token(ContractExecutable::StellarAsset, "native");
    assert_eq!(asset_of(&native), Some(Asset::native()));
    let false_one = token(ContractExecutable::Wasm(Hash([1; 32])), &name);
    assert_eq!(asset_of(&false_one), None);
  }

  #[test]
  fn a_token_is_trusted_for_its_issuer_and_not_for_its_code() {
    let list = List::default();
    assert!(is_trusted(&Asset::native(), &list));
    assert!(is_trusted(&Asset::usdc(), &list));
    let other = Asset::new("USDC", WELL_KNOWN[1].1);
    assert!(!is_trusted(&other, &list));
  }

  #[test]
  fn an_hour_that_runs_counts_in_full() {
    assert_eq!(full_hour(7200), 7200);
    assert_eq!(full_hour(7201), 10_800);
    assert_eq!(end_of(date(1970, 1, 1)).unwrap(), DAY);
  }
}
