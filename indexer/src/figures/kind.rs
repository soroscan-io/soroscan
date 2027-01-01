use std::collections::BTreeSet;

use super::named::Naming;

/// What a contract is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
  Holds(Kind),
  Names(Naming),
}

impl Role {
  /// One that names pools may answer for each of them like a pool, but holds
  /// nothing itself.
  pub fn of(functions: &BTreeSet<&[u8]>) -> Option<Self> {
    let naming = Naming::of(functions).map(Self::Names);
    naming.or_else(|| Kind::of(functions).map(Self::Holds))
  }
}

/// How the figures of a contract are read, as told by its functions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
  /// Shares of one pot of money.
  Vault {
    asset: Option<&'static str>,
    decimals: bool,
    strategy: bool,
  },
  /// A vault that spreads its money over named places.
  SpreadVault,
  /// A lending pool with many tokens.
  Reserves,
  /// A lending pool with one token.
  Cash,
  /// A trading pool that lists its tokens.
  Tokens,
  /// A trading pool that tells everything at once.
  PoolInfo,
  /// A trading pool with a first and a second token.
  Pair,
  /// Bets on a price, paid out of a vault.
  Market,
}

impl Kind {
  /// None for a contract that says nothing of what is known here.
  pub fn of(functions: &BTreeSet<&[u8]>) -> Option<Self> {
    let has = |name: &str| functions.contains(name.as_bytes());
    let has_all = |names: &[&str]| names.iter().all(|name| has(name));
    if has_all(&["total_assets", "total_supply"]) {
      return Some(Self::Vault {
        asset: ["query_asset", "asset"].into_iter().find(|name| has(name)),
        decimals: has("decimals"),
        strategy: has("get_strategy"),
      });
    }
    let rules: [(&[&str], Self); 7] = [
      (
        &["fetch_total_managed_funds", "get_assets", "total_supply"],
        Self::SpreadVault,
      ),
      (&["get_reserve_list", "get_reserve"], Self::Reserves),
      (
        &[
          "get_total_underlying",
          "get_total_borrowed",
          "get_underlying_token",
        ],
        Self::Cash,
      ),
      (&["get_tokens", "get_reserves"], Self::Tokens),
      (&["query_pool_info"], Self::PoolInfo),
      (&["token_0", "token_1", "get_reserves"], Self::Pair),
      (
        &["get_market_data", "get_vault", "get_token", "get_status"],
        Self::Market,
      ),
    ];
    let known = rules.into_iter().find(|(names, _)| has_all(names));
    known.map(|(_, kind)| kind)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn kind(names: &[&str]) -> Option<Kind> {
    Kind::of(&names.iter().map(|name| name.as_bytes()).collect())
  }

  #[test]
  fn one_that_names_pools_is_no_pool() {
    let pool = ["get_reserves", "get_tokens"];
    let router = [
      &pool[..],
      &["get_tokens_sets_count", "get_pools_for_tokens_range"],
    ];
    let role =
      |names: Vec<&str>| Role::of(&names.into_iter().map(|name| name.as_bytes()).collect());
    assert_eq!(role(pool.to_vec()), Some(Role::Holds(Kind::Tokens)));
    assert_eq!(role(router.concat()), Some(Role::Names(Naming::Sets)));
    assert_eq!(role(vec!["transfer"]), None);
  }

  #[test]
  fn a_contract_is_known_by_its_functions() {
    let vault = |asset, decimals, strategy| Kind::Vault {
      asset,
      decimals,
      strategy,
    };
    for (names, wanted) in [
      (
        &["total_assets", "total_supply"][..],
        Some(vault(None, false, false)),
      ),
      (
        &[
          "asset",
          "decimals",
          "get_strategy",
          "query_asset",
          "total_assets",
          "total_supply",
        ],
        Some(vault(Some("query_asset"), true, true)),
      ),
      (
        &["asset", "total_assets", "total_supply"],
        Some(vault(Some("asset"), false, false)),
      ),
      (&["get_reserve", "get_reserve_list"], Some(Kind::Reserves)),
      (&["get_reserves", "get_tokens"], Some(Kind::Tokens)),
      (&["get_reserves", "token_0", "token_1"], Some(Kind::Pair)),
      (&["query_pool_info"], Some(Kind::PoolInfo)),
      (&["get_reserves"], None),
      (&["total_assets"], None),
      (&["balance", "total_supply", "transfer"], None),
      (&[], None),
    ] {
      assert_eq!(kind(names), wanted, "{names:?}");
    }
  }
}
