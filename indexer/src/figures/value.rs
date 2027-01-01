//! What lies in contracts, in digital dollars.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

use deadpool_postgres::Pool;
use jiff::civil::Date;
use jiff::{SignedDuration, Timestamp};
use serde::Serialize;
use stellar_strkey::Contract;

use super::members::{self, Member, Members};
use super::model::{self, Amount, Figures, Holdings};
use super::prices::{Prices, between, day_of};
use super::store::{self, known, newest};
use crate::error::Result;

/// A contract that said nothing for longer is left out of the newest value.
/// Small ones are read once a day, at any hour of it.
const STILL_NEW: SignedDuration = SignedDuration::from_hours(48);
/// How many contracts can come with those that are asked for.
pub const MOST_NAMED: u16 = 1000;
const MOST_NAMED_BY_DAY: u16 = 100;
/// How many figures an answer about many days is made of. A hundred contracts
/// have fewer in a year, so none that is asked for is ever left out.
const MOST_FIGURES: usize = 40_000;
/// A digital dollar has seven decimals.
const DOLLAR: i128 = 10_000_000;

/// Who names a contract that is not in the public list, or that is in it too.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Origin {
  pub of: String,
  /// In the words of the contract, which anybody can choose.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub name: Option<String>,
  /// Anybody can make one through the contract that names it.
  #[serde(rename = "open", skip_serializing_if = "is_false")]
  pub is_open: bool,
}

// serde gives a reference
#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_false(flag: &bool) -> bool {
  !*flag
}

impl From<&Member> for Origin {
  fn from(member: &Member) -> Self {
    Self {
      of: format!("{}", Contract(member.named_by)),
      name: member.name.clone(),
      is_open: member.is_open,
    }
  }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Part {
  pub contract: String,
  #[serde(flatten)]
  pub origin: Option<Origin>,
  /// None when an empty contract does not say it.
  pub asset: Option<String>,
  /// Without what is lent out.
  pub amount: Amount,
  pub usd: String,
  /// The contract that has it now, whose own figures count it too.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub inside: Option<String>,
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Unpriced {
  pub contract: String,
  #[serde(flatten)]
  pub origin: Option<Origin>,
  /// None when the contract does not say it.
  pub asset: Option<String>,
  /// Only a place that anybody could have written says that it is there.
  #[serde(skip_serializing_if = "is_false")]
  pub unproven: bool,
  /// Nobody has looked for the price of this token on this day.
  #[serde(skip_serializing_if = "is_false")]
  pub unasked: bool,
  /// What it says is there, only when that is unproven.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub amount: Option<Amount>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Value {
  /// The time of the newest figures.
  pub at: Timestamp,
  pub parts: Vec<Part>,
  pub unpriced: BTreeSet<Unpriced>,
}

/// The smallest contracts that an answer has no room for.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct LeftOut {
  pub contracts: usize,
  /// What they have held at most, together, in whole dollars.
  pub most_usd: String,
}

impl LeftOut {
  /// None when nothing is left out.
  fn of(most: &[i64]) -> Option<Self> {
    let sum = most.iter().copied().map(i128::from).sum::<i128>();
    (!most.is_empty()).then(|| Self {
      contracts: most.len(),
      most_usd: sum.to_string(),
    })
  }
}

struct Asked {
  contracts: Vec<[u8; 32]>,
  members: Members,
  left_out: Option<LeftOut>,
}

/// How many contracts can come with `asked` ones for each of the last `days`.
fn most_named(days: u16, asked: usize) -> u16 {
  let room = MOST_FIGURES.checked_div(usize::from(days)).unwrap_or(0);
  let room = u16::try_from(room.saturating_sub(asked)).unwrap_or(u16::MAX);
  room.min(MOST_NAMED_BY_DAY)
}

/// The newest value of these contracts, or of all, or the one of each of the
/// last days.
pub async fn values(
  pool: &Pool,
  contracts: Option<Vec<[u8; 32]>>,
  days: Option<u16>,
  now: Timestamp,
) -> Result<(Vec<Value>, Option<LeftOut>)> {
  let Asked {
    contracts,
    members,
    left_out,
  } = match contracts {
    Some(asked) => {
      let limit = days.map_or(MOST_NAMED, |days| most_named(days, asked.len()));
      let beyond = members::beyond(pool, &asked, limit).await?;
      let (contracts, members) = with_named(pool, asked, limit).await?;
      Asked {
        contracts,
        members,
        left_out: LeftOut::of(&beyond),
      }
    }
    None => all(pool).await?,
  };
  let by_day: BTreeMap<Date, Vec<Figures>> = if let Some(days) = days {
    let mut by_day: BTreeMap<Date, Vec<Figures>> = BTreeMap::new();
    for figures in store::days(pool, &contracts, now, days).await? {
      let day = day_of(figures.taken_at);
      by_day.entry(day).or_default().push(figures);
    }
    by_day
  } else {
    let newest = still_new(newest(pool, &contracts).await?, now);
    BTreeMap::from([(day_of(now), newest)])
  };
  let (Some(first), Some(last)) = (by_day.keys().next(), by_day.keys().next_back()) else {
    return Ok((Vec::new(), left_out));
  };
  let all = || by_day.values().flatten();
  let tokens = distinct(all().flat_map(|figures| figures.holdings.assets()));
  let prices = between(pool, &tokens, *first, *last).await?;
  let places = distinct(all().flat_map(|figures| {
    let is_open = is_open(members.get(&figures.contract));
    places_of(&figures.holdings, is_open)
  }));
  let read = if let Some(days) = days {
    store::days(pool, &places, now, days).await?
  } else {
    // whoever said nothing for too long counts nothing of what it was given
    still_new(newest(pool, &places).await?, now)
  };
  let read = read.iter();
  let read = read.filter(|figures| !matches!(figures.holdings, Holdings::Market(_)));
  let read = read.map(|figures| {
    let day = days.map_or_else(|| day_of(now), |_| day_of(figures.taken_at));
    (figures.contract, day)
  });
  let read: BTreeSet<([u8; 32], Date)> = read.collect();
  let values = by_day.iter();
  let values = values.filter_map(|(day, figures)| value(*day, figures, &members, &read, &prices));
  Ok((values.collect(), left_out))
}

fn still_new(mut figures: Vec<Figures>, now: Timestamp) -> Vec<Figures> {
  let oldest = now.checked_sub(STILL_NEW).unwrap_or(now);
  figures.retain(|figures| figures.taken_at >= oldest);
  figures
}

fn is_open(member: Option<&Member>) -> bool {
  member.is_some_and(|member| member.is_open && !member.is_listed)
}

/// These contracts and the largest of those that they name.
pub async fn with_named(
  pool: &Pool,
  asked: Vec<[u8; 32]>,
  limit: u16,
) -> Result<(Vec<[u8; 32]>, Members)> {
  let members = members::of(pool, &asked, limit).await?;
  let mut contracts = asked;
  let known: BTreeSet<[u8; 32]> = contracts.iter().copied().collect();
  let mut named: Vec<&Member> = members
    .values()
    .filter(|member| !known.contains(&member.contract))
    .collect();
  named.sort_unstable_by_key(|member| (Reverse(member.most), member.contract));
  contracts.extend(named.into_iter().map(|member| member.contract));
  Ok((contracts, members))
}

async fn all(pool: &Pool) -> Result<Asked> {
  let members = members::all(pool).await?;
  let most = usize::from(MOST_NAMED);
  // the listed ones are always among all
  let too_many = members.iter().skip(most).filter(|member| !member.is_listed);
  let (too_many, beyond): (BTreeSet<[u8; 32]>, Vec<i64>) = too_many
    .map(|member| (member.contract, member.most))
    .unzip();
  let known = known(pool).await?.into_iter().map(|(id, _)| id);
  let contracts = known.filter(|id| !too_many.contains(id)).collect();
  let members = members.into_iter().take(most);
  let members = members.map(|member| (member.contract, member)).collect();
  Ok(Asked {
    contracts,
    members,
    left_out: LeftOut::of(&beyond),
  })
}

/// What contracts hold in whole dollars, with what they have lent out. Only
/// what a vault holds in places that are known counts, and there is None for a
/// contract whose own code could say anything.
pub async fn worth(
  pool: &Pool,
  figures: &[Figures],
  now: Timestamp,
) -> Result<BTreeMap<[u8; 32], Option<i64>>> {
  let day = day_of(now);
  let tokens = distinct(figures.iter().flat_map(|figures| figures.holdings.assets()));
  let prices = between(pool, &tokens, day, day).await?;
  let worth = figures.iter().map(|figures| {
    if !figures.is_proven {
      return (figures.contract, None);
    }
    let mut lying = lying(&figures.holdings, true, |_| false);
    if let Holdings::Lending(lending) = &figures.holdings {
      let reserves = lending.reserves.iter();
      lying = reserves
        .map(|reserve| Lies::there(Some(&reserve.asset), reserve.supplied.get()))
        .collect();
    }
    let worth = lying.iter().filter(|lies| !lies.unproven);
    let worth = worth.filter_map(|lies| lies.worth(&prices, day));
    let worth = worth.fold(0, i128::saturating_add).checked_div(DOLLAR);
    let worth = worth.and_then(|worth| i64::try_from(worth).ok());
    (figures.contract, Some(worth.unwrap_or(i64::MAX)))
  });
  Ok(worth.collect())
}

fn distinct<'a>(addresses: impl Iterator<Item = &'a String>) -> Vec<[u8; 32]> {
  let ids = addresses.filter_map(|address| Some(Contract::from_string(address).ok()?.0));
  let ids: BTreeSet<[u8; 32]> = ids.collect();
  ids.into_iter().collect()
}

fn places_of(holdings: &Holdings, is_open: bool) -> impl Iterator<Item = &String> {
  let parts = match holdings {
    Holdings::Vault(vault) => vault.parts.as_slice(),
    Holdings::Lending(_) | Holdings::Pool(_) | Holdings::Market(_) => &[],
  };
  let parts = parts.iter().filter(move |part| part.is_known || !is_open);
  parts.flat_map(places)
}

/// Where the money of a part may be counted too, the last place first.
fn places(part: &model::Part) -> impl Iterator<Item = &String> {
  part.lent_to.iter().chain([&part.contract])
}

struct Lies {
  asset: Option<String>,
  amount: i128,
  inside: Option<String>,
  unproven: bool,
}

impl Lies {
  fn there(asset: Option<&String>, amount: i128) -> Self {
    Self {
      asset: asset.cloned(),
      amount,
      inside: None,
      unproven: false,
    }
  }

  // an amount was counted above zero, or was cut to it
  fn amount(&self) -> Option<Amount> {
    Amount::new(self.amount.max(0))
  }

  fn worth(&self, prices: &Prices, day: Date) -> Option<i128> {
    let token = Contract::from_string(self.asset.as_ref()?).ok()?;
    prices.of(token.0, day)?.worth(self.amount()?)
  }

  // a contract that does not say its token gives nothing to look for
  fn is_asked(&self, prices: &Prices, day: Date) -> bool {
    let token = self
      .asset
      .as_ref()
      .map(|asset| Contract::from_string(asset));
    token.is_none_or(|token| token.is_ok_and(|token| prices.is_asked(token.0, day)))
  }
}

/// The value of figures of one day. `read` has the contracts whose figures of
/// that day count what others placed there. None without figures.
pub fn value(
  day: Date,
  figures: &[Figures],
  members: &Members,
  read: &BTreeSet<([u8; 32], Date)>,
  prices: &Prices,
) -> Option<Value> {
  let at = figures.iter().map(|figures| figures.taken_at).max()?;
  let mut parts = Vec::new();
  // what is unproven in several places is told once, as a sum
  let mut unpriced: BTreeMap<Unpriced, i128> = BTreeMap::new();
  for figures in figures {
    let contract = format!("{}", Contract(figures.contract));
    let member = members.get(&figures.contract);
    let origin = member.map(Origin::from);
    let is_proven = figures.is_proven;
    let mut lying = lying(&figures.holdings, is_open(member), |place| {
      is_proven && read.contains(&(place, day))
    });
    for lies in &mut lying {
      lies.unproven |= !is_proven;
    }
    for lies in lying {
      let Some(amount) = lies.amount() else {
        continue;
      };
      let usd = if amount.get() == 0 && is_proven {
        Some(0)
      } else {
        lies.worth(prices, day).filter(|_| !lies.unproven)
      };
      if let Some(usd) = usd {
        parts.push(Part {
          contract: contract.clone(),
          origin: origin.clone(),
          asset: lies.asset,
          amount,
          usd: dollars(usd),
          inside: lies.inside,
        });
      } else {
        let unknown = Unpriced {
          contract: contract.clone(),
          origin: origin.clone(),
          unasked: !lies.unproven && !lies.is_asked(prices, day),
          asset: lies.asset,
          unproven: lies.unproven,
          amount: None,
        };
        let sum = unpriced.entry(unknown).or_default();
        *sum = sum.saturating_add(amount.get());
      }
    }
  }
  let unpriced = unpriced.into_iter().map(|(unknown, sum)| Unpriced {
    amount: Amount::new(sum).filter(|_| unknown.unproven),
    ..unknown
  });
  Some(Value {
    at,
    parts,
    unpriced: unpriced.collect(),
  })
}

/// What lies where. Bets of traders are no deposits, so a market has none. A
/// vault that anybody can make may name places that lie, so unless it stands
/// in the public list, what is there counts only when the place is known.
fn lying(holdings: &Holdings, is_open: bool, is_read: impl Fn([u8; 32]) -> bool) -> Vec<Lies> {
  match holdings {
    Holdings::Vault(vault) => {
      let is_read = |place: &&String| {
        let place = Contract::from_string(place);
        place.is_ok_and(|place| is_read(place.0))
      };
      let asset = vault.asset.as_ref();
      let mut left = vault.total.get();
      let mut lies = Vec::new();
      for part in &vault.parts {
        let unproven = is_open && !part.is_known;
        let inside = places(part).find(is_read).filter(|_| !unproven).cloned();
        if inside.is_some() || (unproven && part.amount.get() > 0) {
          left = left.saturating_sub(part.amount.get());
          lies.push(Lies {
            inside,
            unproven,
            ..Lies::there(asset, part.amount.get())
          });
        }
      }
      lies.push(Lies::there(asset, left));
      lies
    }
    Holdings::Lending(lending) => {
      let reserves = lending.reserves.iter();
      let left = reserves.map(|reserve| {
        let (supplied, borrowed) = (reserve.supplied.get(), reserve.borrowed.get());
        Lies::there(Some(&reserve.asset), supplied.saturating_sub(borrowed))
      });
      left.collect()
    }
    Holdings::Pool(pool) => {
      let held = pool.tokens.iter();
      let held = held.map(|held| Lies::there(Some(&held.asset), held.amount.get()));
      held.collect()
    }
    Holdings::Market(_) => Vec::new(),
  }
}

fn dollars(amount: i128) -> String {
  let digits = format!("{amount:0>8}");
  let (whole, rest) = digits.split_at(digits.len().saturating_sub(7));
  match rest.trim_end_matches('0') {
    "" => whole.to_owned(),
    rest => format!("{whole}.{rest}"),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::figures::model::{Lending, Market, Part as Place, Reserve, Vault};
  use crate::figures::prices::Price;
  use jiff::civil::date;
  use serde_json::json;

  const DAY: Date = date(2026, 12, 30);

  fn name(id: u8) -> String {
    format!("{}", Contract([id; 32]))
  }

  fn sum(amount: i128) -> Amount {
    Amount::new(amount).unwrap()
  }

  fn figures(id: u8, holdings: Holdings) -> Figures {
    Figures {
      contract: [id; 32],
      taken_at: Timestamp::from_second(1_798_600_000).unwrap(),
      ledger: 1,
      from_ledger: false,
      is_proven: true,
      holdings,
    }
  }

  fn vault(asset: Option<u8>, total: i128, places: &[(u8, i128)]) -> Holdings {
    let places = places.iter().map(|(id, amount)| Place {
      contract: name(*id),
      name: String::new(),
      amount: sum(*amount),
      paused: false,
      lent_to: None,
      is_known: false,
    });
    Holdings::Vault(Vault {
      asset: asset.map(name),
      total: sum(total),
      shares: sum(1),
      share_decimals: None,
      strategy: None,
      parts: places.collect(),
      idle: None,
      owed: None,
    })
  }

  #[test]
  fn counts_what_lies_there_and_says_what_lies_elsewhere() {
    let reserve = |supplied, borrowed| Reserve {
      asset: name(9),
      supplied: sum(supplied),
      borrowed: sum(borrowed),
    };
    let lending = Holdings::Lending(Lending {
      reserves: vec![reserve(90_000_000, 40_000_000), reserve(5, 6)],
    });
    let market = Holdings::Market(Market {
      asset: name(9),
      vault: name(1),
      long: sum(1),
      short: sum(1),
      long_margin: sum(1),
      short_margin: sum(1),
      status: 0,
    });
    let all = [
      figures(1, vault(Some(9), 100, &[(2, 30), (7, 50)])),
      figures(2, lending),
      figures(3, market),
      figures(4, vault(None, 5, &[])),
      figures(5, vault(Some(8), 5, &[])),
      figures(6, vault(Some(8), 0, &[])),
    ];
    let price = Price { paid: 1, bought: 2 };
    let prices = Prices::from_iter([(([9; 32], DAY), Some(price)), (([8; 32], DAY), None)]);
    let read = BTreeSet::from([([2; 32], DAY)]);
    let part = |contract, amount: &str, usd| json!({"contract": name(contract), "asset": name(9), "amount": amount, "usd": usd});
    let mut inside = part(1, "30", "0.0000015");
    inside["inside"] = json!(name(2));
    let value = value(DAY, &all, &Members::new(), &read, &prices).unwrap();
    assert_eq!(
      serde_json::to_value(value).unwrap(),
      json!({
        "at": "2026-12-30T03:06:40Z",
        "parts": [
          inside,
          part(1, "70", "0.0000035"),
          part(2, "50000000", "2.5"),
          part(2, "0", "0"),
          {"contract": name(6), "asset": name(8), "amount": "0", "usd": "0"},
        ],
        "unpriced": [
          {"contract": name(4), "asset": null},
          {"contract": name(5), "asset": name(8)},
        ],
      })
    );
    assert_eq!(
      super::value(DAY, &[], &Members::new(), &read, &prices),
      None
    );
  }

  #[test]
  fn a_vault_that_anybody_can_make_has_only_what_is_known() {
    let mut holdings = vault(Some(9), 100, &[(2, 30), (3, 50), (4, 0)]);
    if let Holdings::Vault(vault) = &mut holdings {
      vault.parts[0].lent_to = Some(name(7));
      vault.parts[0].is_known = true;
      // it says so, but it could be anything
      vault.parts[1].lent_to = Some(name(7));
    }
    let member = Member {
      contract: [1; 32],
      named_by: [5; 32],
      name: Some("Rich".to_owned()),
      is_open: true,
      is_listed: false,
      most: 0,
    };
    let mut listed = member.clone();
    listed.is_listed = true;
    let listed = Members::from([([1; 32], listed)]);
    let members = Members::from([([1; 32], member)]);
    let price = Price { paid: 1, bought: 1 };
    let prices = Prices::from_iter([(([9; 32], DAY), Some(price))]);
    let read = BTreeSet::from([([7; 32], DAY)]);
    let all = [figures(1, holdings)];
    let told = |members: &Members| {
      let value = value(DAY, &all, members, &read, &prices).unwrap();
      serde_json::to_value(value).unwrap()
    };
    let open = told(&members);
    let part = |amount: &str, usd: &str| json!({"contract": name(1), "of": name(5), "name": "Rich", "open": true, "asset": name(9), "amount": amount, "usd": usd});
    let mut inside = part("30", "0.000003");
    inside["inside"] = json!(name(7));
    assert_eq!(open["parts"], json!([inside, part("20", "0.000002")]));
    let unproven = json!([{"contract": name(1), "of": name(5), "name": "Rich", "open": true, "asset": name(9), "unproven": true, "amount": "50"}]);
    assert_eq!(open["unpriced"], unproven);
    let listed = told(&listed);
    assert_eq!(listed["parts"].as_array().unwrap().len(), 3);
    assert_eq!(listed["parts"][1]["inside"], json!(name(7)));
    assert_eq!(listed["unpriced"], json!([]));
  }

  #[test]
  fn what_unknown_code_says_is_told_but_not_counted() {
    let held = |asset, amount| model::Held {
      asset: name(asset),
      amount: Amount::new(amount).unwrap(),
    };
    let reserve = model::Reserve {
      asset: name(9),
      supplied: Amount::new(70).unwrap(),
      borrowed: Amount::new(30).unwrap(),
    };
    let mut all = [
      figures(1, vault(Some(9), 100, &[(7, 60)])),
      figures(2, vault(Some(9), 0, &[])),
      figures(
        3,
        Holdings::Pool(model::Pool {
          tokens: vec![held(8, 5), held(9, 0)],
        }),
      ),
      figures(
        4,
        Holdings::Lending(model::Lending {
          reserves: vec![reserve],
        }),
      ),
    ];
    for figures in &mut all {
      figures.is_proven = false;
    }
    let price = Price { paid: 1, bought: 1 };
    let prices = Prices::from_iter([(([9; 32], DAY), Some(price))]);
    let value = value(DAY, &all, &Members::new(), &BTreeSet::new(), &prices).unwrap();
    let value = serde_json::to_value(value).unwrap();
    assert_eq!(value["parts"], json!([]));
    let told = |contract, asset, amount: &str| json!({"contract": name(contract), "asset": name(asset), "unproven": true, "amount": amount});
    let mut all = [
      told(1, 9, "100"),
      told(2, 9, "0"),
      told(3, 8, "5"),
      told(3, 9, "0"),
      told(4, 9, "40"),
    ];
    all.sort_by_key(|one| [one["contract"].to_string(), one["asset"].to_string()]);
    assert_eq!(value["unpriced"], json!(all));
  }

  #[test]
  fn places_that_nobody_knows_are_not_looked_up() {
    let mut holdings = vault(Some(9), 100, &[(2, 30), (3, 50)]);
    if let Holdings::Vault(vault) = &mut holdings {
      vault.parts[0].is_known = true;
    }
    assert_eq!(places_of(&holdings, true).collect::<Vec<_>>(), [&name(2)]);
    assert_eq!(places_of(&holdings, false).count(), 2);
  }

  #[test]
  fn an_answer_has_an_end_and_says_what_it_leaves_out() {
    for (days, asked, named) in [(7, 1, 100), (90, 100, 100), (365, 16, 93), (365, 100, 9)] {
      assert_eq!(most_named(days, asked), named, "{days} {asked}");
    }
    assert_eq!(LeftOut::of(&[]), None);
    let left = LeftOut::of(&[5, i64::MAX]).unwrap();
    assert_eq!(
      (left.contracts, left.most_usd.as_str()),
      (2, "9223372036854775812")
    );
  }

  #[test]
  fn dollars_have_up_to_seven_decimals() {
    assert_eq!(dollars(0), "0");
    assert_eq!(dollars(1), "0.0000001");
    assert_eq!(dollars(12_300_000), "1.23");
    assert_eq!(dollars(170_000_000), "17");
  }

  #[test]
  fn a_price_of_the_day_before_counts_until_there_is_a_new_one() {
    let price = |paid| Some(Price { paid, bought: 1 });
    let prices = Prices::from_iter([
      (([9; 32], date(2026, 12, 27)), price(1)),
      (([9; 32], date(2026, 12, 29)), price(2)),
      (([9; 32], date(2026, 12, 30)), None),
    ]);
    let of = |id, day| prices.of([id; 32], date(2026, 12, day));
    assert_eq!(of(9, 27), price(1));
    assert_eq!(of(9, 28), price(1));
    assert_eq!(of(9, 29), price(2));
    assert_eq!(of(9, 30), None);
    assert_eq!(of(9, 26), None);
    assert_eq!(of(8, 30), None);
    let is_asked = |id, day| prices.is_asked([id; 32], date(2026, 12, day));
    assert!(is_asked(9, 28) && is_asked(9, 30));
    assert!(!is_asked(9, 26) && !is_asked(8, 30));
  }
}
