use std::collections::{BTreeMap, BTreeSet, HashMap};

use deadpool_postgres::Pool;
use reqwest::{Client, Url};
use stellar_strkey::Contract;

use super::chain::{Program, Servers};
use super::kind::{Kind, Role};
use super::members::{self, Member};
use super::model::{Holdings, Part};
use super::named::{Naming, named};
use super::read::Failure;
use crate::error::Result;
use crate::pages::list::List;

/// The contracts that say what they hold.
pub(super) type Telling = Vec<([u8; 32], Kind)>;

/// By the hash of the code, which never changes.
pub(super) type Roles = BTreeMap<[u8; 32], Option<Role>>;

/// Everything that is read: contracts of the public list, and what these name.
#[derive(Debug, Default)]
pub(super) struct Directory {
  pub listed: Telling,
  /// Without those that are listed, the largest first.
  pub named: Vec<(Member, Kind)>,
  /// All addresses of the list, also of contracts that hold nothing.
  addresses: BTreeSet<[u8; 32]>,
  /// By the contract that names them: what it installs, and what those of them
  /// run that stand in the list.
  codes: BTreeMap<[u8; 32], BTreeSet<[u8; 32]>>,
  /// Where vaults keep money, as far as it was looked up.
  places: HashMap<[u8; 32], Option<Program>>,
}

/// Reads the list and asks its contracts what they name.
pub(super) async fn look_up(
  chain: &Servers,
  client: &Client,
  list: &Url,
  pool: &Pool,
  roles: &mut Roles,
) -> Result<Directory> {
  let list = List::fetch(client, list).await?;
  let addresses = list.names.keys();
  let addresses = addresses.filter_map(|address| Some(Contract::from_string(address).ok()?.0));
  let addresses: BTreeSet<[u8; 32]> = addresses.collect();
  let ids: Vec<[u8; 32]> = addresses.iter().copied().collect();
  let programs = chain.programs_of(&ids).await?;
  learn(chain, roles, &programs).await?;
  let role_of = |program: &Program| roles.get(&program.code).copied().flatten();

  let mut listed = Telling::new();
  for (contract, program) in &programs {
    match role_of(program) {
      Some(Role::Holds(kind)) => listed.push((*contract, kind)),
      Some(Role::Names(naming)) => ask(chain, pool, *contract, naming).await?,
      None => {}
    }
  }

  members::mark(pool, &ids).await?;
  let members = members::all(pool).await?;
  let ids: Vec<[u8; 32]> = members.iter().map(|member| member.contract).collect();
  let of_members = chain.programs_of(&ids).await?;
  learn(chain, roles, &of_members).await?;
  let names = of_members.iter();
  let names: Vec<_> = names
    .map(|(id, program)| (*id, program.name.clone()))
    .collect();
  members::rename(pool, &names).await?;
  let installed = programs.iter();
  let installed = installed.map(|(id, program)| (*id, program.hashes.iter().copied().collect()));
  let mut codes: BTreeMap<[u8; 32], BTreeSet<[u8; 32]>> = installed.collect();
  let mut named = Vec::new();
  for member in members {
    let program = of_members.get(&member.contract);
    if let Some(program) = program.filter(|_| member.is_listed) {
      codes
        .entry(member.named_by)
        .or_default()
        .insert(program.code);
    }
    let role = program.and_then(|program| roles.get(&program.code).copied().flatten());
    if let Some(Role::Holds(kind)) = role
      && !member.is_listed
    {
      named.push((member, kind));
    }
  }
  Ok(Directory {
    listed,
    named,
    codes,
    addresses,
    places: HashMap::new(),
  })
}

async fn learn(
  chain: &Servers,
  roles: &mut Roles,
  programs: &BTreeMap<[u8; 32], Program>,
) -> Result<()> {
  let new = programs.values().map(|program| program.code);
  let new: BTreeSet<[u8; 32]> = new.filter(|code| !roles.contains_key(code)).collect();
  roles.extend(chain.roles_of(new.into_iter()).await?);
  Ok(())
}

async fn ask(chain: &Servers, pool: &Pool, by: [u8; 32], naming: Naming) -> Result<()> {
  let known = members::count(pool, by).await?;
  match named(chain, by, naming, known).await {
    Ok(named) => members::keep(pool, by, naming, &named).await,
    Err(Failure::Contract(reason)) => {
      eprintln!("figures: {}: {reason:?}", Contract(by));
      Ok(())
    }
    Err(Failure::Servers(error)) => Err(error),
  }
}

impl Directory {
  /// Who names a contract that anybody could have made, None for any other.
  pub fn open(&self, contract: [u8; 32]) -> Option<[u8; 32]> {
    let mut named = self.named.iter().map(|(member, _)| member);
    let member = named.find(|member| member.contract == contract)?;
    member.is_open.then_some(member.named_by)
  }

  /// Whether those that `by` names run this code as it was made for them. What
  /// anybody else runs is no proof: a contract can write its own entries and
  /// then take on code that trusts them.
  pub fn is_proven(&self, by: [u8; 32], code: [u8; 32]) -> bool {
    self
      .codes
      .get(&by)
      .is_some_and(|codes| codes.contains(&code))
  }

  /// Says of each place of a vault where it brings the money.
  pub async fn settle(&mut self, chain: &Servers, holdings: &mut Holdings) -> Result<()> {
    let Holdings::Vault(vault) = holdings else {
      return Ok(());
    };
    let id = |part: &Part| Some(Contract::from_string(&part.contract).ok()?.0);
    let new = vault.parts.iter().filter_map(id);
    let new: BTreeSet<[u8; 32]> = new.filter(|id| !self.places.contains_key(id)).collect();
    if !new.is_empty() {
      let new: Vec<[u8; 32]> = new.into_iter().collect();
      let mut programs = chain.programs_of(&new).await?;
      let found = new.into_iter().map(|id| (id, programs.remove(&id)));
      self.places.extend(found);
    }
    for part in &mut vault.parts {
      let Some(id) = id(part) else {
        continue;
      };
      let program = self.places.get(&id).and_then(Option::as_ref);
      part.lent_to = program.and_then(|program| program.pool.clone());
      part.is_known = self.addresses.contains(&id);
    }
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::figures::model::{Amount, Vault};

  const LISTED: [u8; 32] = [1; 32];
  const POOL: [u8; 32] = [2; 32];
  const CODE: [u8; 32] = [9; 32];
  const FACTORY: [u8; 32] = [7; 32];

  fn name(id: [u8; 32]) -> String {
    format!("{}", Contract(id))
  }

  fn program(code: [u8; 32], pool: Option<[u8; 32]>) -> Option<Program> {
    Some(Program {
      code,
      name: None,
      pool: pool.map(name),
      since: 1,
      hashes: Vec::new(),
    })
  }

  #[tokio::test]
  async fn the_word_of_a_place_alone_proves_nothing() {
    let places = [
      (LISTED, program([8; 32], None)),
      // its code is known and it names a real pool, but it could have written
      // anything before it took on that code
      ([10; 32], program(CODE, Some(POOL))),
      ([14; 32], None),
    ];
    let mut directory = Directory {
      listed: vec![(POOL, Kind::Reserves)],
      addresses: BTreeSet::from([LISTED, POOL]),
      codes: BTreeMap::from([(FACTORY, BTreeSet::from([CODE]))]),
      places: HashMap::from(places.clone()),
      ..Directory::default()
    };
    let nothing = Amount::new(0).unwrap();
    let parts = places.iter().map(|(id, _)| Part {
      contract: name(*id),
      name: String::new(),
      amount: nothing,
      paused: false,
      lent_to: None,
      is_known: false,
    });
    let mut holdings = Holdings::Vault(Vault {
      asset: None,
      total: nothing,
      shares: nothing,
      share_decimals: None,
      strategy: None,
      parts: parts.collect(),
      idle: None,
      owed: None,
    });
    // everything is known already, so nobody is asked
    let chain = Servers::new(Vec::new());
    directory.settle(&chain, &mut holdings).await.unwrap();
    let Holdings::Vault(vault) = holdings else {
      panic!("another kind");
    };
    let known: Vec<bool> = vault.parts.iter().map(|part| part.is_known).collect();
    assert_eq!(known, [true, false, false]);
    assert_eq!(vault.parts[1].lent_to, Some(name(POOL)));
    assert_eq!(vault.parts[2].lent_to, None);
  }

  #[test]
  fn code_proves_something_only_below_the_one_that_gives_it() {
    let member = |id, is_open| Member {
      contract: [id; 32],
      named_by: FACTORY,
      name: None,
      is_open,
      is_listed: false,
      most: 0,
    };
    let directory = Directory {
      named: vec![
        (member(3, true), Kind::Pair),
        (member(4, false), Kind::Pair),
      ],
      codes: BTreeMap::from([(FACTORY, BTreeSet::from([CODE])), (LISTED, BTreeSet::new())]),
      ..Directory::default()
    };
    assert_eq!(directory.open([3; 32]), Some(FACTORY));
    assert_eq!(directory.open([4; 32]), None);
    assert_eq!(directory.open(LISTED), None);
    assert!(directory.is_proven(FACTORY, CODE));
    assert!(!directory.is_proven(FACTORY, [8; 32]));
    assert!(!directory.is_proven(LISTED, CODE));
    assert!(!directory.is_proven(POOL, CODE));
  }
}
