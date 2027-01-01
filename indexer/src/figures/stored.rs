//! What contracts hold, read from the entries that they keep in the ledger.
//!
//! How a contract keeps its figures is its own affair. So a way to read them
//! counts for a contract only when it gives now what the contract itself says.

use stellar_strkey::Contract;
use stellar_xdr::{
  ContractDataDurability, ContractExecutable, ContractId, Hash, LedgerEntryData, LedgerKey,
  LedgerKeyContractData, ScAddress, ScVal,
};

use super::chain::instance_key;
use super::model::{Amount, Held, Holdings, Lending, Market, Pool, Reserve, Vault};
use super::read::{market, reserve};
use super::values::{Reading, amount, contract, field, list, number, stored, variant, variant_of};

const MOST_TOKENS: usize = 20;
/// Interest that a lending pool counts only when somebody uses the token.
const MOST_INTEREST_PERCENT: i128 = 5;
/// What that share leaves out of small amounts.
const MOST_ROUNDED: i128 = 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Way {
  /// All that a vault has lies on its own balance, but for what it has lent
  /// and counts itself.
  Balance(Vault),
  /// A vault keeps both numbers.
  Counted(Vault),
  Reserves(Vec<String>),
  /// The money there, and what is lent out, without what belongs to the pool.
  Cash(String),
  /// A pool keeps names and amounts in its instance.
  Instance,
  /// The amounts of these two tokens have entries of their own.
  Numbered(Vec<String>),
  Market,
}

/// The entries of a contract, and how its figures are made of them. The first
/// entry is always the instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stored {
  way: Way,
  pub keys: Vec<LedgerKey>,
}

fn id(address: &str) -> Reading<[u8; 32]> {
  let id = Contract::from_string(address).map_err(|error| error.to_string())?;
  Ok(id.0)
}

pub(super) fn data_key(contract: [u8; 32], key: ScVal) -> LedgerKey {
  LedgerKey::ContractData(LedgerKeyContractData {
    contract: ScAddress::Contract(ContractId(Hash(contract))),
    key,
    durability: ContractDataDurability::Persistent,
  })
}

fn address(contract: [u8; 32]) -> ScVal {
  ScVal::Address(ScAddress::Contract(ContractId(Hash(contract))))
}

/// The ways that a contract with these figures may keep them.
pub fn ways(contract: [u8; 32], holdings: &Holdings) -> Reading<Vec<Stored>> {
  let own = |way, keys: Vec<ScVal>| {
    let keys = keys.into_iter().map(|key| data_key(contract, key));
    let keys = std::iter::once(instance_key(contract)).chain(keys);
    Stored {
      way,
      keys: keys.collect(),
    }
  };
  Ok(match holdings {
    // money in several places is counted by the places
    Holdings::Vault(vault) if vault.idle.is_some() => Vec::new(),
    Holdings::Vault(vault) => {
      let mut ways = vec![own(
        Way::Counted(vault.clone()),
        vec![variant("TotalSupply")?],
      )];
      if let Some(asset) = &vault.asset {
        let mut way = own(Way::Balance(vault.clone()), Vec::new());
        let balance = variant_of("Balance", vec![address(contract)])?;
        way.keys.push(data_key(id(asset)?, balance));
        ways.push(way);
      }
      ways
    }
    Holdings::Lending(lending) => {
      let assets = lending.reserves.iter().map(|reserve| reserve.asset.clone());
      let assets: Vec<String> = assets.collect();
      let data = |asset: &String| variant_of("ResData", vec![address(id(asset)?)]);
      let data = assets.iter().map(data).collect::<Reading<_>>()?;
      let mut ways = vec![own(Way::Reserves(assets.clone()), data)];
      if let [asset] = assets.as_slice() {
        let names = [
          "ManagedCash",
          "TotalBorrowed",
          "TotalReserves",
          "TotalAdminFees",
        ];
        let keys = names.into_iter().map(variant).collect::<Reading<_>>()?;
        ways.push(own(Way::Cash(asset.clone()), keys));
      }
      ways
    }
    Holdings::Pool(pool) => {
      let assets = pool.tokens.iter().map(|token| token.asset.clone());
      vec![
        own(Way::Instance, Vec::new()),
        own(
          Way::Numbered(assets.collect()),
          vec![ScVal::U32(1), ScVal::U32(2)],
        ),
      ]
    }
    Holdings::Market(_) => vec![own(Way::Market, vec![variant("MarketData")?])],
  })
}

/// The hash of the code that an instance runs.
pub fn code_of(instance: Option<&LedgerEntryData>) -> Option<[u8; 32]> {
  if let Some(LedgerEntryData::ContractData(data)) = instance
    && let ScVal::ContractInstance(instance) = &data.val
    && let ContractExecutable::Wasm(hash) = &instance.executable
  {
    return Some(hash.0);
  }
  None
}

impl Stored {
  /// `entries` are in the order of the keys, None for one that did not exist.
  pub fn read(&self, entries: &[Option<LedgerEntryData>]) -> Reading<Holdings> {
    let values: Vec<Option<&ScVal>> = entries.iter().map(|entry| value(entry.as_ref())).collect();
    let at = |place: usize| {
      let value = values.get(place).copied().flatten();
      value.ok_or_else(|| "an entry is missing".to_owned())
    };
    let instance = at(0)?;
    Ok(match &self.way {
      Way::Balance(vault) => {
        let lent = stored(instance, "DeployedAssets");
        let lent = lent.map_or(Ok(None), |lent| amount(lent).map(Some))?;
        let lent = lent.map_or(0, Amount::get);
        let total = balance(at(1)?)?.get().checked_add(lent);
        Holdings::Vault(Vault {
          total: total.and_then(Amount::new).ok_or("a sum is out of range")?,
          shares: amount(stored(instance, "TotalSupply")?)?,
          ..vault.clone()
        })
      }
      Way::Counted(vault) => Holdings::Vault(Vault {
        total: amount(stored(instance, "TotalAssets")?)?,
        shares: amount(at(1)?)?,
        ..vault.clone()
      }),
      Way::Reserves(assets) => {
        let data = values.iter().skip(1);
        // a token that was not there yet has no entry
        let known = assets
          .iter()
          .zip(data)
          .filter_map(|(asset, data)| Some((asset, (*data)?)));
        let reserves = known.map(|(asset, data)| reserve(asset.clone(), data));
        let reserves: Vec<Reserve> = reserves.collect::<Reading<_>>()?;
        if reserves.is_empty() {
          return Err("it had no reserve".to_owned());
        }
        Holdings::Lending(Lending { reserves })
      }
      Way::Cash(asset) => {
        let [cash, borrowed, reserves, fees] = [at(1)?, at(2)?, at(3)?, at(4)?].map(amount);
        let borrowed = borrowed?;
        let supplied = cash?.get().checked_add(borrowed.get());
        let supplied = supplied.and_then(|sum| sum.checked_sub(reserves.ok()?.get()));
        let supplied = supplied.and_then(|sum| sum.checked_sub(fees.ok()?.get()));
        let reserve = Reserve {
          asset: asset.clone(),
          supplied: supplied
            .and_then(Amount::new)
            .ok_or("a sum is out of range")?,
          borrowed,
        };
        Holdings::Lending(Lending {
          reserves: vec![reserve],
        })
      }
      Way::Instance => Holdings::Pool(Pool {
        tokens: tokens(instance)?,
      }),
      Way::Numbered(assets) => {
        let held = |(asset, value): (&String, &Option<&ScVal>)| {
          let value = value.ok_or("an entry is missing")?;
          let (asset, amount) = (asset.clone(), amount(value)?);
          Ok(Held { asset, amount })
        };
        let tokens = assets.iter().zip(values.iter().skip(1)).map(held);
        Holdings::Pool(Pool {
          tokens: tokens.collect::<Reading<_>>()?,
        })
      }
      Way::Market => {
        let status = number(stored(instance, "Status")?)?;
        let asset = contract(stored(instance, "Token")?)?;
        let vault = contract(stored(instance, "Vault")?)?;
        let data: Market = market(asset, vault, status, at(1)?)?;
        Holdings::Market(data)
      }
    })
  }

  /// Whether these entries say the same as the contract. A lending pool adds
  /// the interest since the last use, which its entries do not have yet.
  pub fn is_right(&self, entries: &[Option<LedgerEntryData>], told: &Holdings) -> bool {
    let Ok(read) = self.read(entries) else {
      return false;
    };
    match (&self.way, &read, told) {
      (Way::Reserves(_), Holdings::Lending(read), Holdings::Lending(told)) => {
        let pairs = read.reserves.iter().zip(&told.reserves);
        read.reserves.len() == told.reserves.len()
          && pairs.into_iter().all(|(read, told)| {
            read.asset == told.asset
              && is_near(read.supplied, told.supplied)
              && is_near(read.borrowed, told.borrowed)
          })
      }
      _ => read == *told,
    }
  }
}

fn is_near(read: Amount, told: Amount) -> bool {
  let (read, told) = (read.get(), told.get());
  let most = read
    .checked_div(100)
    .and_then(|part| part.checked_mul(MOST_INTEREST_PERCENT));
  let most = most.and_then(|most| read.checked_add(most)?.checked_add(MOST_ROUNDED));
  told >= read && most.is_some_and(|most| told <= most)
}

pub(super) fn value(entry: Option<&LedgerEntryData>) -> Option<&ScVal> {
  if let LedgerEntryData::ContractData(data) = entry? {
    return Some(&data.val);
  }
  None
}

// Stellar assets keep it with what the holder may do
fn balance(value: &ScVal) -> Reading<Amount> {
  amount(field(value, "amount").unwrap_or(value))
}

fn tokens(instance: &ScVal) -> Reading<Vec<Held>> {
  if let (Ok(assets), Ok(amounts)) = (stored(instance, "Tokens"), stored(instance, "Reserves")) {
    let (assets, amounts) = (list(assets, MOST_TOKENS)?, list(amounts, MOST_TOKENS)?);
    if assets.len() != amounts.len() {
      return Err("each token has to have an amount".to_owned());
    }
    return assets.iter().zip(amounts).map(held).collect();
  }
  let named = [
    ["TokenA", "ReserveA", "TokenB", "ReserveB"],
    ["Token0", "Reserve0", "Token1", "Reserve1"],
  ];
  for [first, first_amount, second, second_amount] in named {
    if let Ok(first) = stored(instance, first) {
      return Ok(vec![
        held((first, stored(instance, first_amount)?))?,
        held((stored(instance, second)?, stored(instance, second_amount)?))?,
      ]);
    }
  }
  Ok(vec![
    held((numbered(instance, 0)?, numbered(instance, 2)?))?,
    held((numbered(instance, 1)?, numbered(instance, 3)?))?,
  ])
}

fn held((asset, value): (&ScVal, &ScVal)) -> Reading<Held> {
  Ok(Held {
    asset: contract(asset)?,
    amount: amount(value)?,
  })
}

fn numbered(instance: &ScVal, number: u32) -> Reading<&ScVal> {
  let ScVal::ContractInstance(instance) = instance else {
    return Err("it is no instance".to_owned());
  };
  let mut entries = instance.storage.iter().flat_map(|storage| storage.iter());
  let entry = entries.find(|entry| entry.key == ScVal::U32(number));
  let entry = entry.ok_or_else(|| format!("it keeps nothing under {number}"))?;
  Ok(&entry.val)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::figures::values::made::{
    address as contract_of, instance, int, list as made_list, record,
  };
  use stellar_xdr::{ContractDataEntry, ExtensionPoint};

  const OWN: [u8; 32] = [1; 32];

  fn named(id: u8) -> String {
    format!("{}", Contract([id; 32]))
  }

  fn sum(amount: i128) -> Amount {
    Amount::new(amount).unwrap()
  }

  fn data(value: ScVal) -> Option<LedgerEntryData> {
    Some(LedgerEntryData::ContractData(ContractDataEntry {
      ext: ExtensionPoint::V0,
      contract: address_of(OWN),
      key: ScVal::Void,
      durability: ContractDataDurability::Persistent,
      val: value,
    }))
  }

  fn address_of(id: [u8; 32]) -> ScAddress {
    ScAddress::Contract(ContractId(Hash(id)))
  }

  fn keeps(entries: &[(&str, ScVal)]) -> Option<LedgerEntryData> {
    let entries = entries.iter();
    let entries = entries.map(|(name, value)| (variant(name).unwrap(), value.clone()));
    data(instance(&entries.collect::<Vec<_>>()))
  }

  /// The places in the list of the ways that say the same as the contract.
  fn right(told: &Holdings, entries: &[Vec<Option<LedgerEntryData>>]) -> Vec<bool> {
    let ways = ways(OWN, told).unwrap();
    assert_eq!(ways.len(), entries.len());
    let pairs = ways.iter().zip(entries);
    pairs
      .map(|(way, entries)| {
        assert_eq!(way.keys.len(), entries.len());
        assert_eq!(way.keys[0], instance_key(OWN));
        way.is_right(entries, told)
      })
      .collect()
  }

  fn vault(total: i128, shares: i128) -> Holdings {
    Holdings::Vault(Vault {
      asset: Some(named(2)),
      total: sum(total),
      shares: sum(shares),
      share_decimals: Some(7),
      strategy: None,
      parts: Vec::new(),
      idle: None,
      owed: None,
    })
  }

  #[test]
  fn a_vault_has_its_balance_and_what_it_lent() {
    let counted = vec![keeps(&[]), None];
    let balance = |lent: &[(&str, ScVal)], held| {
      let kept = [&[("TotalSupply", int(9))], lent].concat();
      vec![keeps(&kept), data(held)]
    };
    let with_rights = record(&[("amount", int(7)), ("authorized", ScVal::Bool(true))]);
    let plain = [counted.clone(), balance(&[], with_rights.clone())];
    assert_eq!(right(&vault(7, 9), &plain), [false, true]);
    assert_eq!(right(&vault(8, 9), &plain), [false, false]);
    let lent = [counted, balance(&[("DeployedAssets", int(3))], int(7))];
    assert_eq!(right(&vault(10, 9), &lent), [false, true]);
    let itself = vec![keeps(&[("TotalAssets", int(7))]), data(int(9))];
    let both = [itself, vec![keeps(&[]), None]];
    assert_eq!(right(&vault(7, 9), &both), [true, false]);
  }

  #[test]
  fn a_vault_with_places_has_no_entries_that_count_it() {
    let Holdings::Vault(mut vault) = vault(7, 9) else {
      panic!("another kind");
    };
    vault.idle = Some(sum(0));
    assert_eq!(ways(OWN, &Holdings::Vault(vault)).unwrap(), []);
  }

  fn lending(supplied: i128, borrowed: i128) -> Holdings {
    let reserve = Reserve {
      asset: named(2),
      supplied: sum(supplied),
      borrowed: sum(borrowed),
    };
    Holdings::Lending(Lending {
      reserves: vec![reserve],
    })
  }

  #[test]
  fn a_lending_pool_may_be_behind_by_some_interest() {
    let unit = 1_000_000_000_000;
    let reserve = record(&[
      ("b_rate", int(unit)),
      ("b_supply", int(1_000_000)),
      ("d_rate", int(unit)),
      ("d_supply", int(500_000)),
    ]);
    let entries = [vec![keeps(&[]), data(reserve)], vec![None; 5]];
    for (supplied, borrowed, is_right) in [
      (1_000_000, 500_000, true),
      (1_051_000, 526_000, true),
      (1_051_001, 500_000, false),
      (999_999, 500_000, false),
      (1_000_000, 499_999, false),
    ] {
      let told = lending(supplied, borrowed);
      assert_eq!(
        right(&told, &entries),
        [is_right, false],
        "{supplied} {borrowed}"
      );
    }
  }

  #[test]
  fn a_pool_with_one_token_keeps_four_numbers() {
    let numbers = [9_961_658_651, 51_793_892, 12_710, 0].map(|number| data(int(number)));
    let cash = [vec![keeps(&[])], numbers.to_vec()].concat();
    let entries = [vec![keeps(&[]), None], cash.clone()];
    assert_eq!(
      right(&lending(10_013_439_833, 51_793_892), &entries),
      [false, true]
    );
    assert_eq!(
      right(&lending(10_013_439_834, 51_793_892), &entries),
      [false, false]
    );
    let mut without = cash;
    without[3] = None;
    let entries = [vec![keeps(&[]), None], without];
    assert_eq!(
      right(&lending(10_013_439_833, 51_793_892), &entries),
      [false, false]
    );
  }

  #[test]
  fn trading_pools_keep_amounts_under_many_names() {
    let held = |(id, amount)| Held {
      asset: named(id),
      amount: sum(amount),
    };
    let told = Holdings::Pool(Pool {
      tokens: [(2, 7), (3, 8)].map(held).to_vec(),
    });
    let (first, second) = (contract_of(2), contract_of(3));
    let both = |names: [&str; 4]| {
      let values = [first.clone(), int(7), second.clone(), int(8)];
      keeps(&names.into_iter().zip(values).collect::<Vec<_>>())
    };
    let lists = keeps(&[
      ("Tokens", made_list(&[first.clone(), second.clone()])),
      ("Reserves", made_list(&[int(7), int(8)])),
    ]);
    let values = [first.clone(), second.clone(), int(7), int(8)];
    let numbers = (0..).map(ScVal::U32).zip(values);
    for kept in [
      both(["TokenA", "ReserveA", "TokenB", "ReserveB"]),
      both(["Token0", "Reserve0", "Token1", "Reserve1"]),
      lists,
      data(instance(&numbers.collect::<Vec<_>>())),
    ] {
      let entries = [vec![kept.clone()], vec![kept, None, None]];
      assert_eq!(right(&told, &entries), [true, false]);
    }
    let own = vec![keeps(&[]), data(int(7)), data(int(8))];
    assert_eq!(right(&told, &[vec![keeps(&[])], own]), [false, true]);
    let uneven = keeps(&[
      ("Tokens", made_list(&[first, second])),
      ("Reserves", made_list(&[int(7)])),
    ]);
    let entries = [vec![uneven.clone()], vec![uneven, None, None]];
    assert_eq!(right(&told, &entries), [false, false]);
  }

  #[test]
  fn a_market_keeps_what_it_tells() {
    let sides = |long, short| record(&[("long", int(long)), ("short", int(short))]);
    let open = record(&[("margin", sides(3, 4)), ("notional", sides(30, 40))]);
    let kept = keeps(&[
      ("Status", ScVal::U32(0)),
      ("Token", contract_of(2)),
      ("Vault", contract_of(3)),
    ]);
    let told = Holdings::Market(market(named(2), named(3), 0, &open).unwrap());
    assert_eq!(
      right(&told, &[vec![kept.clone(), data(open.clone())]]),
      [true]
    );
    let closed = Holdings::Market(market(named(2), named(3), 4, &open).unwrap());
    assert_eq!(right(&closed, &[vec![kept.clone(), data(open)]]), [false]);
    assert_eq!(right(&told, &[vec![kept, None]]), [false]);
  }

  #[test]
  fn an_instance_tells_its_code() {
    assert_eq!(code_of(keeps(&[]).as_ref()), Some([9; 32]));
    assert_eq!(code_of(data(int(1)).as_ref()), None);
    assert_eq!(code_of(None), None);
  }
}
