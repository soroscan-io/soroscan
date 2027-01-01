//! How each kind of contract is asked, and what its answers have to look like.

use std::array;
use std::collections::BTreeMap;

use stellar_xdr::ScVal;

use super::chain::Chain;
use super::kind::Kind;
use super::model::{Amount, Held, Holdings, Lending, Market, Part, Pool, Reserve, Vault};
use super::values::{amount, contract, field, flag, list, name, number};
use crate::error::Error;

/// The unit of the rates of a lending pool. A pool with another one would be
/// wrong by a factor of a thousand and more.
const RATE: i128 = 1_000_000_000_000;

const MOST_RESERVES: usize = 60;
const MOST_TOKENS: usize = 20;
const MOST_PARTS: usize = 50;
/// A new ledger comes every five seconds, which is time for fourteen requests.
const MOST_ASKED: usize = 12;

#[derive(Debug)]
pub enum Failure {
  /// No server answered; it says nothing about the contract.
  Servers(Error),
  Contract(String),
}

impl From<Error> for Failure {
  fn from(error: Error) -> Self {
    Self::Servers(error)
  }
}

impl From<String> for Failure {
  fn from(reason: String) -> Self {
    Self::Contract(reason)
  }
}

pub type Read<T> = Result<T, Failure>;

/// What a contract holds, and the ledger of its last answer.
pub async fn read(chain: &impl Chain, contract: [u8; 32], kind: Kind) -> Read<(u32, Holdings)> {
  let asked = Asked { chain, contract };
  match kind {
    Kind::Vault {
      asset,
      decimals,
      strategy,
    } => asked.vault(asset, decimals, strategy).await,
    Kind::SpreadVault => asked.spread_vault().await,
    Kind::Reserves => asked.reserves().await,
    Kind::Cash => asked.cash().await,
    Kind::Tokens => asked.tokens().await,
    Kind::PoolInfo => asked.pool_info().await,
    Kind::Pair => asked.pair().await,
    Kind::Market => asked.market().await,
  }
}

struct Asked<'a, C> {
  chain: &'a C,
  contract: [u8; 32],
}

impl<C: Chain> Asked<'_, C> {
  async fn dated(&self, function: &str, arguments: Vec<ScVal>) -> Read<(u32, ScVal)> {
    let answer = self.chain.call(self.contract, function, arguments).await?;
    let failed = |reason| Failure::Contract(format!("{function}: {reason}"));
    Ok((answer.ledger, answer.value.map_err(failed)?))
  }

  async fn value(&self, function: &str) -> Read<ScVal> {
    Ok(self.dated(function, Vec::new()).await?.1)
  }

  // None when the contract has nothing to say, which does not spoil the rest
  async fn optional<T>(
    &self,
    function: Option<&str>,
    read: impl FnOnce(&ScVal) -> Result<T, String>,
  ) -> Read<Option<T>> {
    let Some(function) = function else {
      return Ok(None);
    };
    match self.value(function).await {
      Ok(value) => Ok(read(&value).ok()),
      Err(Failure::Contract(_)) => Ok(None),
      Err(failure) => Err(failure),
    }
  }

  /// The answers of functions that count together. Between two ledgers somebody
  /// may have put money in, so the oldest answer is asked for again until all
  /// are from the same ledger.
  async fn together<const N: usize>(&self, functions: [&str; N]) -> Read<(u32, [ScVal; N])> {
    let mut answers = array::from_fn(|_| (0, ScVal::Void));
    for turn in 0..MOST_ASKED {
      let at = turn.checked_rem(N).unwrap_or(0);
      if let (Some(function), Some(answer)) = (functions.get(at), answers.get_mut(at)) {
        *answer = self.dated(function, Vec::new()).await?;
      }
      let ledger = answers.first().map_or(0, |(ledger, _)| *ledger);
      if ledger > 0 && answers.iter().all(|(of, _)| *of == ledger) {
        return Ok((ledger, answers.map(|(_, value)| value)));
      }
    }
    let reason = format!("{}: never from the same ledger", functions.join(", "));
    Err(Failure::Contract(reason))
  }

  async fn vault(
    &self,
    asset: Option<&str>,
    decimals: bool,
    strategy: bool,
  ) -> Read<(u32, Holdings)> {
    let asset = self.optional(asset, contract).await?;
    let decimals = self
      .optional(decimals.then_some("decimals"), number)
      .await?;
    let strategy = self
      .optional(strategy.then_some("get_strategy"), contract)
      .await?;
    let (ledger, [total, shares]) = self.together(["total_assets", "total_supply"]).await?;
    let vault = Vault {
      asset,
      total: amount(&total)?,
      shares: amount(&shares)?,
      share_decimals: decimals,
      strategy,
      parts: Vec::new(),
      idle: None,
      owed: None,
    };
    Ok((ledger, Holdings::Vault(vault)))
  }

  async fn spread_vault(&self) -> Read<(u32, Holdings)> {
    let decimals = self.optional(Some("decimals"), number).await?;
    let names = names(&self.value("get_assets").await?)?;
    let functions = ["fetch_total_managed_funds", "total_supply"];
    let (ledger, [funds, shares]) = self.together(functions).await?;
    let vault = spread(&funds, &names, amount(&shares)?, decimals)?;
    Ok((ledger, Holdings::Vault(vault)))
  }

  async fn reserves(&self) -> Read<(u32, Holdings)> {
    let assets = self.value("get_reserve_list").await?;
    let mut reserves = Vec::new();
    let mut last = 0;
    for asset in list(&assets, MOST_RESERVES)? {
      let (ledger, value) = self.dated("get_reserve", vec![asset.clone()]).await?;
      reserves.push(reserve(contract(asset)?, field(&value, "data")?)?);
      last = ledger;
    }
    // without a reserve nothing says from which ledger the answer is
    if reserves.is_empty() {
      return Err(Failure::Contract("it has no reserve".to_owned()));
    }
    Ok((last, Holdings::Lending(Lending { reserves })))
  }

  async fn cash(&self) -> Read<(u32, Holdings)> {
    let asset = contract(&self.value("get_underlying_token").await?)?;
    let functions = ["get_total_underlying", "get_total_borrowed"];
    let (ledger, [supplied, borrowed]) = self.together(functions).await?;
    let reserve = Reserve {
      asset,
      supplied: amount(&supplied)?,
      borrowed: amount(&borrowed)?,
    };
    let reserves = vec![reserve];
    Ok((ledger, Holdings::Lending(Lending { reserves })))
  }

  async fn tokens(&self) -> Read<(u32, Holdings)> {
    let assets = self.value("get_tokens").await?;
    let assets = list(&assets, MOST_TOKENS)?.iter().map(contract);
    let assets = assets.collect::<Result<_, _>>()?;
    self.pool(assets).await
  }

  async fn pair(&self) -> Read<(u32, Holdings)> {
    let first = contract(&self.value("token_0").await?)?;
    let second = contract(&self.value("token_1").await?)?;
    self.pool(vec![first, second]).await
  }

  async fn pool(&self, assets: Vec<String>) -> Read<(u32, Holdings)> {
    let (ledger, amounts) = self.dated("get_reserves", Vec::new()).await?;
    let amounts = list(&amounts, MOST_TOKENS)?;
    if amounts.len() != assets.len() || assets.is_empty() {
      let reason = format!("{} amounts of {} tokens", amounts.len(), assets.len());
      return Err(Failure::Contract(reason));
    }
    let held = |(asset, value): (String, &ScVal)| {
      let amount = amount(value)?;
      Ok(Held { asset, amount })
    };
    let tokens = assets.into_iter().zip(amounts).map(held);
    let tokens = tokens.collect::<Result<_, String>>()?;
    Ok((ledger, Holdings::Pool(Pool { tokens })))
  }

  async fn pool_info(&self) -> Read<(u32, Holdings)> {
    let (ledger, info) = self.dated("query_pool_info", Vec::new()).await?;
    let held = |name| {
      let side = field(&info, name)?;
      Ok(Held {
        asset: contract(field(side, "address")?)?,
        amount: amount(field(side, "amount")?)?,
      })
    };
    let tokens = ["asset_a", "asset_b"].into_iter().map(held);
    let tokens = tokens.collect::<Result<_, String>>()?;
    Ok((ledger, Holdings::Pool(Pool { tokens })))
  }

  async fn market(&self) -> Read<(u32, Holdings)> {
    let asset = contract(&self.value("get_token").await?)?;
    let vault = contract(&self.value("get_vault").await?)?;
    let status = number(&self.value("get_status").await?)?;
    let (ledger, data) = self.dated("get_market_data", Vec::new()).await?;
    let market = market(asset, vault, status, &data)?;
    Ok((ledger, Holdings::Market(market)))
  }
}

pub(super) fn market(
  asset: String,
  vault: String,
  status: u32,
  data: &ScVal,
) -> Result<Market, String> {
  let side = |what, side| amount(field(field(data, what)?, side)?);
  Ok(Market {
    asset,
    vault,
    long: side("notional", "long")?,
    short: side("notional", "short")?,
    long_margin: side("margin", "long")?,
    short_margin: side("margin", "short")?,
    status,
  })
}

/// Reads what a pool keeps about a token: shares, and what one of them is worth.
pub(super) fn reserve(asset: String, data: &ScVal) -> Result<Reserve, String> {
  let worth = |shares, rate| {
    let (shares, rate) = (amount(field(data, shares)?)?, amount(field(data, rate)?)?);
    let worth = shares.get().checked_mul(rate.get());
    let worth = worth.and_then(|worth| Amount::new(worth.checked_div(RATE)?));
    worth.ok_or_else(|| "an amount is out of range".to_owned())
  };
  // debts only grow, from one unit on
  if amount(field(data, "d_rate")?)?.get() < RATE {
    return Err("its rates have another unit".to_owned());
  }
  Ok(Reserve {
    asset,
    supplied: worth("b_supply", "b_rate")?,
    borrowed: worth("d_supply", "d_rate")?,
  })
}

pub(super) type Names = BTreeMap<String, String>;

fn names(assets: &ScVal) -> Result<Names, String> {
  let mut names = Names::new();
  for asset in list(assets, 1)? {
    for strategy in list(field(asset, "strategies")?, MOST_PARTS)? {
      let address = contract(field(strategy, "address")?)?;
      names.insert(address, name(field(strategy, "name")?)?);
    }
  }
  Ok(names)
}

/// `names` has the parts by their address.
pub(super) fn spread(
  funds: &ScVal,
  names: &Names,
  shares: Amount,
  share_decimals: Option<u32>,
) -> Result<Vault, String> {
  let [funds] = list(funds, 1)? else {
    return Err("it has no funds".to_owned());
  };
  let part = |given: &ScVal| {
    let contract = contract(field(given, "strategy_address")?)?;
    let name = names.get(&contract).cloned();
    Ok(Part {
      name: name.ok_or_else(|| format!("nothing names {contract}"))?,
      amount: amount(field(given, "amount")?)?,
      paused: flag(field(given, "paused")?)?,
      lent_to: None,
      is_known: false,
      contract,
    })
  };
  let parts = list(field(funds, "strategy_allocations")?, MOST_PARTS)?;
  let parts: Vec<Part> = parts.iter().map(part).collect::<Result<_, String>>()?;
  let (total, idle) = (
    amount(field(funds, "total_amount")?)?,
    amount(field(funds, "idle_amount")?)?,
  );
  let mut held = parts.iter().map(|part| part.amount.get());
  let sum = held.try_fold(idle.get(), i128::checked_add);
  if sum != Some(total.get()) {
    return Err("its parts do not add up".to_owned());
  }
  Ok(Vault {
    asset: Some(contract(field(funds, "asset")?)?),
    total,
    shares,
    share_decimals,
    strategy: None,
    parts,
    idle: Some(idle),
    owed: None,
  })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::figures::chain::Answer;
  use crate::figures::values::made::{address, int, list, record, text};
  use serde_json::json;
  use std::cell::Cell;
  use stellar_strkey::Contract;

  const VAULT: Kind = Kind::Vault {
    asset: Some("asset"),
    decimals: true,
    strategy: true,
  };

  /// Every answer comes from the next ledger until `still` answers were given.
  struct Fake {
    answers: Vec<(&'static str, ScVal)>,
    asked: Cell<u32>,
    still: u32,
    broken: bool,
  }

  fn fake(answers: Vec<(&'static str, ScVal)>) -> Fake {
    Fake {
      answers,
      asked: Cell::new(0),
      still: 0,
      broken: false,
    }
  }

  impl Chain for Fake {
    async fn call(
      &self,
      _: [u8; 32],
      function: &str,
      arguments: Vec<ScVal>,
    ) -> crate::error::Result<Answer> {
      if self.broken {
        return Err(Error::Unexpected("no server".to_owned()));
      }
      self.asked.set(self.asked.get() + 1);
      let mut answers = self.answers.iter();
      let own = |(name, value): &&(&str, ScVal)| {
        let asset = field(value, "asset").ok();
        *name == function && arguments.first().is_none_or(|given| asset == Some(given))
      };
      let value = answers.find(own).map(|(_, value)| value.clone());
      Ok(Answer {
        ledger: 100 + self.asked.get().min(self.still),
        value: value.ok_or_else(|| "trapped".to_owned()),
      })
    }
  }

  async fn told(fake: &Fake, kind: Kind) -> serde_json::Value {
    let (_, holdings) = read(fake, [1; 32], kind).await.unwrap();
    serde_json::to_value(holdings).unwrap()
  }

  async fn refused(answers: Vec<(&'static str, ScVal)>, kind: Kind) -> String {
    match read(&fake(answers), [1; 32], kind).await {
      Err(Failure::Contract(reason)) => reason,
      other => panic!("{other:?}"),
    }
  }

  fn name(id: u8) -> String {
    format!("{}", Contract([id; 32]))
  }

  fn vault() -> Vec<(&'static str, ScVal)> {
    vec![
      ("asset", address(2)),
      ("decimals", ScVal::U32(13)),
      ("total_assets", int(320)),
      ("total_supply", int(i128::MAX)),
    ]
  }

  #[tokio::test]
  async fn a_vault_tells_what_it_can() {
    assert_eq!(
      told(&fake(vault()), VAULT).await,
      json!({"vault": {
        "asset": name(2), "total": "320", "shares": i128::MAX.to_string(),
        "share_decimals": 13, "strategy": null, "parts": [], "idle": null,
      }})
    );
  }

  #[tokio::test]
  async fn a_number_that_is_missing_or_wrong_is_a_failure() {
    let without = |name| {
      let mut answers = vault();
      answers.retain(|(function, _)| *function != name);
      answers
    };
    let reason = refused(without("total_assets"), VAULT).await;
    assert_eq!(reason, "total_assets: trapped");
    let mut below = without("total_supply");
    below.push(("total_supply", int(-1)));
    assert_eq!(refused(below, VAULT).await, "an amount is out of range");
  }

  #[tokio::test]
  async fn numbers_that_count_together_are_of_one_ledger() {
    // decimals, asset and strategy come first
    let mut moving = fake(vault());
    moving.still = 7;
    let (ledger, _) = read(&moving, [1; 32], VAULT).await.unwrap();
    assert_eq!((ledger, moving.asked.get()), (107, 8));
    moving.still = u32::MAX;
    let never = read(&moving, [1; 32], VAULT).await;
    assert!(matches!(never, Err(Failure::Contract(_))), "{never:?}");
  }

  #[tokio::test]
  async fn a_server_that_fails_says_nothing_about_the_contract() {
    let mut broken = fake(vault());
    broken.broken = true;
    let outcome = read(&broken, [1; 32], VAULT).await;
    assert!(matches!(outcome, Err(Failure::Servers(_))));
  }

  fn spread_vault(total: i128, name: &str) -> Vec<(&'static str, ScVal)> {
    let place = |id| {
      record(&[
        ("address", address(id)),
        ("name", text(name)),
        ("paused", ScVal::Bool(false)),
      ])
    };
    let lent = |id, amount| {
      record(&[
        ("amount", int(amount)),
        ("paused", ScVal::Bool(id == 4)),
        ("strategy_address", address(id)),
      ])
    };
    let funds = record(&[
      ("asset", address(2)),
      ("idle_amount", int(5)),
      ("invested_amount", int(70)),
      ("strategy_allocations", list(&[lent(3, 70), lent(4, 0)])),
      ("total_amount", int(total)),
    ]);
    let places = list(&[place(3), place(4)]);
    let assets = record(&[("address", address(2)), ("strategies", places)]);
    vec![
      ("get_assets", list(&[assets])),
      ("fetch_total_managed_funds", list(&[funds])),
      ("total_supply", int(74)),
    ]
  }

  #[tokio::test]
  async fn a_vault_with_places_names_them_and_adds_up() {
    let answers = spread_vault(75, "Pool");
    assert_eq!(
      told(&fake(answers.clone()), Kind::SpreadVault).await,
      json!({"vault": {
        "asset": name(2), "total": "75", "shares": "74", "share_decimals": null, "strategy": null,
        "parts": [
          {"contract": name(3), "name": "Pool", "amount": "70", "paused": false, "is_known": false},
          {"contract": name(4), "name": "Pool", "amount": "0", "paused": true, "is_known": false},
        ],
        "idle": "5",
      }})
    );
    let reason = refused(spread_vault(76, "Pool"), Kind::SpreadVault).await;
    assert_eq!(reason, "its parts do not add up");
    // money in a second token cannot be shown yet
    let mut two = answers;
    let funds = two.iter_mut().find(|(name, _)| name.starts_with("fetch"));
    let funds = &mut funds.unwrap().1;
    let one = values_of(funds);
    *funds = list(&[one.clone(), one]);
    let reason = refused(two, Kind::SpreadVault).await;
    assert_eq!(reason, "a list has 2 values");
  }

  fn values_of(value: &ScVal) -> ScVal {
    super::list(value, 1).unwrap().first().unwrap().clone()
  }

  fn token(id: u8, supply: (i128, i128), debt: (i128, i128)) -> ScVal {
    let data = record(&[
      ("b_rate", int(supply.1)),
      ("b_supply", int(supply.0)),
      ("d_rate", int(debt.1)),
      ("d_supply", int(debt.0)),
    ]);
    record(&[("asset", address(id)), ("data", data)])
  }

  // the first are the numbers of a pool on the network
  #[tokio::test]
  async fn shares_of_a_lending_pool_are_turned_into_tokens() {
    let assets = list(&[address(2), address(3)]);
    let answers = vec![
      ("get_reserve_list", assets),
      (
        "get_reserve",
        token(
          2,
          (59_469_658_706_182, 1_163_397_309_288),
          (155_611_402_254, 1_263_600_408_153),
        ),
      ),
      ("get_reserve", token(3, (7, 475_626_423_249), (0, RATE))),
    ];
    assert_eq!(
      told(&fake(answers), Kind::Reserves).await,
      json!({"lending": {"reserves": [
        {"asset": name(2), "supplied": "69186840923047", "borrowed": "196630631401"},
        {"asset": name(3), "supplied": "3", "borrowed": "0"},
      ]}})
    );
  }

  #[tokio::test]
  async fn a_lending_pool_with_other_rates_is_refused() {
    let rates = |debt| {
      vec![
        ("get_reserve_list", list(&[address(2)])),
        ("get_reserve", token(2, (7, RATE), (2, debt))),
      ]
    };
    let reason = refused(rates(1_263_600_408), Kind::Reserves).await;
    assert_eq!(reason, "its rates have another unit");
    let reason = refused(rates(i128::MAX), Kind::Reserves).await;
    assert_eq!(reason, "an amount is out of range");
    let none = vec![("get_reserve_list", list(&[]))];
    assert_eq!(refused(none, Kind::Reserves).await, "it has no reserve");
  }

  #[tokio::test]
  async fn a_lending_pool_with_one_token_counts_loans_as_supplied() {
    let answers = vec![
      ("get_underlying_token", address(2)),
      ("get_total_underlying", int(100)),
      ("get_total_borrowed", int(40)),
    ];
    let wanted = json!([{"asset": name(2), "supplied": "100", "borrowed": "40"}]);
    let told = told(&fake(answers), Kind::Cash).await;
    assert_eq!(told["lending"]["reserves"], wanted);
  }

  #[tokio::test]
  async fn trading_pools_tell_their_tokens_in_three_ways() {
    let side = |id, amount| record(&[("address", address(id)), ("amount", int(amount))]);
    let info = record(&[("asset_a", side(2, 7)), ("asset_b", side(3, 8))]);
    let amounts = list(&[int(7), int(8)]);
    let wanted = json!({"pool": {"tokens": [
      {"asset": name(2), "amount": "7"}, {"asset": name(3), "amount": "8"},
    ]}});
    let tokens = list(&[address(2), address(3)]);
    for (kind, answers) in [
      (
        Kind::Tokens,
        vec![("get_tokens", tokens), ("get_reserves", amounts.clone())],
      ),
      (
        Kind::Pair,
        vec![
          ("token_0", address(2)),
          ("token_1", address(3)),
          ("get_reserves", amounts.clone()),
        ],
      ),
      (Kind::PoolInfo, vec![("query_pool_info", info)]),
    ] {
      assert_eq!(told(&fake(answers), kind).await, wanted, "{kind:?}");
    }
    let one = vec![
      ("get_tokens", list(&[address(2)])),
      ("get_reserves", amounts),
    ];
    let reason = refused(one, Kind::Tokens).await;
    assert_eq!(reason, "2 amounts of 1 tokens");
  }

  #[tokio::test]
  async fn a_market_tells_both_sides() {
    let sides = |long, short| record(&[("long", int(long)), ("short", int(short))]);
    let data = record(&[("margin", sides(3, 4)), ("notional", sides(30, 40))]);
    let answers = vec![
      ("get_market_data", data),
      ("get_token", address(2)),
      ("get_vault", address(3)),
      ("get_status", ScVal::U32(4)),
    ];
    assert_eq!(
      told(&fake(answers), Kind::Market).await,
      json!({"market": {
        "asset": name(2), "vault": name(3), "long": "30", "short": "40",
        "long_margin": "3", "short_margin": "4", "status": 4,
      }})
    );
  }
}
