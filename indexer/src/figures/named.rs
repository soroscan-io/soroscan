//! Contracts that name the pools and vaults which belong to them.

use std::collections::BTreeSet;

use stellar_strkey::Contract;
use stellar_xdr::{ScVal, UInt128Parts};

use super::chain::Chain;
use super::read::{Failure, Read};
use super::values::{contract, count, list, pairs};

/// Anybody can make pools without an end, and each one costs requests.
const MOST_NAMED: u32 = 5000;
/// So many are asked for one by one before it is time for others.
const MOST_AT_ONCE: u32 = 300;
const SETS_AT_ONCE: u32 = 50;
const MOST_OF_A_SET: usize = 50;

/// How a contract names others, as told by its functions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Naming {
  /// Insures lending pools that were backed with enough money.
  Backstop,
  /// Has pools for each set of tokens.
  Sets,
  /// Lists its pools at once.
  Pools,
  /// Numbers its pairs of tokens.
  Pairs,
  /// Numbers its vaults.
  Vaults,
}

impl Naming {
  pub fn of(functions: &BTreeSet<&[u8]>) -> Option<Self> {
    let rules: [(&[&str], Self); 5] = [
      (
        &["reward_zone", "pool_data", "backstop_token"],
        Self::Backstop,
      ),
      (
        &["get_tokens_sets_count", "get_pools_for_tokens_range"],
        Self::Sets,
      ),
      (&["query_pools", "create_liquidity_pool"], Self::Pools),
      (
        &["all_pairs_length", "all_pairs", "create_pair"],
        Self::Pairs,
      ),
      (&["total_vaults", "get_vault_by_index"], Self::Vaults),
    ];
    let has = |name: &&str| functions.contains(name.as_bytes());
    let known = rules.into_iter().find(|(names, _)| names.iter().all(has));
    known.map(|(_, naming)| naming)
  }

  /// Whether anybody can make one without being asked for a stake or a right.
  pub fn is_open(self) -> bool {
    match self {
      Self::Backstop | Self::Pools => false,
      Self::Sets | Self::Pairs | Self::Vaults => true,
    }
  }
}

/// The contracts that `by` names. Of numbered ones only those that follow the
/// first `known`, because their numbers never change.
pub async fn named(
  chain: &impl Chain,
  by: [u8; 32],
  naming: Naming,
  known: u32,
) -> Read<Vec<[u8; 32]>> {
  let asked = Asked { chain, by };
  match naming {
    Naming::Backstop => asked.at_once("reward_zone").await,
    Naming::Pools => asked.at_once("query_pools").await,
    Naming::Sets => asked.sets().await,
    Naming::Pairs => asked.numbered("all_pairs_length", "all_pairs", known).await,
    Naming::Vaults => {
      asked
        .numbered("total_vaults", "get_vault_by_index", known)
        .await
    }
  }
}

struct Asked<'a, C> {
  chain: &'a C,
  by: [u8; 32],
}

impl<C: Chain> Asked<'_, C> {
  async fn value(&self, function: &str, arguments: Vec<ScVal>) -> Read<ScVal> {
    let answer = self.chain.call(self.by, function, arguments).await?;
    let failed = |reason| Failure::Contract(format!("{function}: {reason}"));
    answer.value.map_err(failed)
  }

  async fn at_once(&self, function: &str) -> Read<Vec<[u8; 32]>> {
    let value = self.value(function, Vec::new()).await?;
    let most = usize::try_from(MOST_NAMED).unwrap_or(usize::MAX);
    let named = list(&value, most)?.iter().map(id);
    Ok(named.collect::<Result<_, _>>()?)
  }

  async fn count(&self, function: &str) -> Read<u32> {
    let count = count(&self.value(function, Vec::new()).await?)?;
    if count > MOST_NAMED {
      let by = Contract(self.by);
      eprintln!("figures: {by} names {count}, only the first {MOST_NAMED} are read");
    }
    Ok(count.min(MOST_NAMED))
  }

  async fn sets(&self) -> Read<Vec<[u8; 32]>> {
    let count = self.count("get_tokens_sets_count").await?;
    let mut named = Vec::new();
    let mut start = 0_u32;
    while start < count {
      let end = start.saturating_add(SETS_AT_ONCE).min(count);
      let range = [start, end].map(|place| {
        ScVal::U128(UInt128Parts {
          hi: 0,
          lo: place.into(),
        })
      });
      let sets = self
        .value("get_pools_for_tokens_range", range.to_vec())
        .await?;
      for set in list(&sets, MOST_OF_A_SET)? {
        let [_, pools] = list(set, 2)? else {
          return Err(Failure::Contract("a set has no pools".to_owned()));
        };
        for (_, pool) in pairs(pools, MOST_OF_A_SET)? {
          named.push(id(pool)?);
        }
      }
      start = end;
    }
    Ok(named)
  }

  async fn numbered(&self, count: &str, one: &str, known: u32) -> Read<Vec<[u8; 32]>> {
    let count = self.count(count).await?;
    let mut named = Vec::new();
    for place in known..count.min(known.saturating_add(MOST_AT_ONCE)) {
      // one that cannot be read must not hide all that were made after it
      match self.value(one, vec![ScVal::U32(place)]).await {
        Ok(value) => named.push(id(&value)?),
        Err(Failure::Contract(reason)) => {
          eprintln!("figures: {}: number {place}: {reason:?}", Contract(self.by));
        }
        Err(failure) => return Err(failure),
      }
    }
    Ok(named)
  }
}

fn id(value: &ScVal) -> Result<[u8; 32], String> {
  let address = contract(value)?;
  let id = Contract::from_string(&address).map_err(|error| error.to_string())?;
  Ok(id.0)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::figures::chain::Answer;
  use crate::figures::values::made::{address, list, record};

  /// Has so many of each, the first with the address 1.
  struct Fake(u32);

  /// One of five cannot be read.
  struct Broken;

  impl Chain for Broken {
    async fn call(
      &self,
      by: [u8; 32],
      function: &str,
      arguments: Vec<ScVal>,
    ) -> crate::error::Result<Answer> {
      if arguments == [ScVal::U32(2)] {
        let value = Err("trapped".to_owned());
        return Ok(Answer { ledger: 1, value });
      }
      Fake(5).call(by, function, arguments).await
    }
  }

  impl Chain for Fake {
    async fn call(
      &self,
      _: [u8; 32],
      function: &str,
      arguments: Vec<ScVal>,
    ) -> crate::error::Result<Answer> {
      let of = |place: u32| address(u8::try_from(place % 250).unwrap() + 1);
      let place = |at: usize| count(&arguments[at]).unwrap();
      let value = match function {
        "reward_zone" | "query_pools" => Ok(list(&[of(0), of(1)])),
        "get_tokens_sets_count" => Ok(ScVal::U128(UInt128Parts {
          hi: 0,
          lo: self.0.into(),
        })),
        "get_pools_for_tokens_range" => {
          assert!(place(1) - place(0) <= SETS_AT_ONCE && place(1) <= self.0);
          let set = |at| list(&[ScVal::Void, record(&[("a", of(at)), ("b", of(at + 1))])]);
          Ok(list(&(place(0)..place(1)).map(set).collect::<Vec<_>>()))
        }
        "all_pairs_length" | "total_vaults" => Ok(ScVal::U32(self.0)),
        "all_pairs" | "get_vault_by_index" => Ok(of(place(0))),
        _ => Err("trapped".to_owned()),
      };
      Ok(Answer { ledger: 1, value })
    }
  }

  async fn first_bytes(fake: Fake, naming: Naming, known: u32) -> Vec<u8> {
    let named = named(&fake, [0; 32], naming, known).await.unwrap();
    named.iter().map(|id| id[0]).collect()
  }

  #[tokio::test]
  async fn every_way_of_naming_is_read_to_its_end() {
    assert_eq!(first_bytes(Fake(2), Naming::Backstop, 0).await, [1, 2]);
    assert_eq!(first_bytes(Fake(2), Naming::Pools, 9).await, [1, 2]);
    let sets = first_bytes(Fake(120), Naming::Sets, 7).await;
    let wanted: Vec<u8> = (1..=120).flat_map(|at| [at, at + 1]).collect();
    assert_eq!(sets, wanted);
    assert_eq!(
      first_bytes(Fake(5), Naming::Pairs, 0).await,
      [1, 2, 3, 4, 5]
    );
    assert_eq!(first_bytes(Fake(5), Naming::Vaults, 3).await, [4, 5]);
    assert!(first_bytes(Fake(5), Naming::Vaults, 5).await.is_empty());
  }

  #[tokio::test]
  async fn one_that_cannot_be_read_does_not_hide_the_others() {
    let found = named(&Broken, [0; 32], Naming::Pairs, 0).await.unwrap();
    let found: Vec<u8> = found.iter().map(|id| id[0]).collect();
    assert_eq!(found, [1, 2, 4, 5]);
  }

  #[tokio::test]
  async fn there_is_an_end_to_what_is_read() {
    let most = usize::try_from(MOST_AT_ONCE).unwrap();
    let start = first_bytes(Fake(u32::MAX), Naming::Pairs, 0).await;
    assert_eq!(start.len(), most);
    let end = first_bytes(Fake(u32::MAX), Naming::Pairs, MOST_NAMED - 2).await;
    assert_eq!(end.len(), 2);
  }

  #[test]
  fn a_contract_that_names_others_is_known_by_its_functions() {
    let naming = |names: &[&str]| Naming::of(&names.iter().map(|name| name.as_bytes()).collect());
    let router = [
      "get_pools_for_tokens_range",
      "get_reserves",
      "get_tokens",
      "get_tokens_sets_count",
    ];
    assert_eq!(naming(&router), Some(Naming::Sets));
    assert_eq!(naming(&["get_reserves", "get_tokens"]), None);
    assert_eq!(naming(&["reward_zone"]), None);
    let factory = ["get_vault_by_index", "total_vaults"];
    assert!(naming(&factory).is_some_and(Naming::is_open));
  }
}
