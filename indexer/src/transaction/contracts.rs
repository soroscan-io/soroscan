//! What contracts say about themselves today, from an RPC server.

use std::collections::HashMap;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use jiff::SignedDuration;
use serde::Deserialize;
use serde_json::json;
use stellar_xdr::{
  ContractDataDurability, ContractExecutable, ContractId, Hash, LedgerEntryData, LedgerKey,
  LedgerKeyContractCode, LedgerKeyContractData, Limits, ReadXdr, ScAddress, ScContractInstance,
  ScMap, ScVal, WriteXdr,
};
use tokio::time::timeout;

use super::code::Code;
use crate::error::{Error, Result};
use crate::lake::xdr_limits;
use crate::recent::Recent;
use crate::remote::Rpc;

const PATIENCE: Duration = Duration::from_secs(3); // with each server
const MOST_KEPT: usize = 2000;
const MOST_CODES_KEPT: usize = 200;
const A_DAY: SignedDuration = SignedDuration::from_hours(24);
const MOST_KEYS: usize = 100; // a server takes 200

// more than any token divides its unit into, and all that an amount has
const MOST_DECIMALS: u32 = 38;
const LONGEST_SYMBOL: usize = 32;

/// How a token of its own writes amounts, in its own words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unit {
  pub decimals: u32,
  pub symbol: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Runs {
  Code([u8; 32]),
  /// The code that the network has for each Stellar asset.
  Asset,
  /// Code that another contract keeps and can change.
  Borrowed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Contract {
  pub runs: Runs,
  pub unit: Option<Unit>,
}

/// What an answer is made with. It lacks what no server could tell.
#[derive(Debug, Default)]
pub struct Known {
  pub contracts: HashMap<[u8; 32], Contract>,
  pub codes: HashMap<[u8; 32], Code>,
}

pub struct Contracts {
  servers: Vec<Rpc>,
  contracts: Recent<[u8; 32], Contract>,
  codes: Recent<[u8; 32], Code>,
}

#[derive(Deserialize)]
struct Entries {
  entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
  xdr: String,
}

impl Contracts {
  pub fn new(servers: Vec<Rpc>) -> Self {
    Self {
      servers,
      contracts: Recent::new(MOST_KEPT),
      codes: Recent::new(MOST_CODES_KEPT),
    }
  }

  /// Leaves out what cannot be read, because the answer is right without it.
  pub async fn know(&self, contracts: &[[u8; 32]], codes: &[[u8; 32]]) -> Known {
    let mut known = Known::default();
    let mut keys = Vec::new();
    for id in contracts {
      match self.contracts.get(id) {
        Some(contract) => drop(known.contracts.insert(*id, contract)),
        None => keys.push(instance_key(*id)),
      }
    }
    for hash in codes {
      match self.codes.get(hash) {
        Some(code) => drop(known.codes.insert(*hash, code)),
        None => keys.push(LedgerKey::ContractCode(LedgerKeyContractCode {
          hash: Hash(*hash),
        })),
      }
    }
    keys.truncate(MOST_KEYS);
    if keys.is_empty() {
      return known;
    }
    match self.entries(&keys).await {
      Ok(entries) => {
        for entry in entries {
          self.learn(entry, &mut known);
        }
      }
      Err(error) => eprintln!("api: contracts: {error}"),
    }
    known
  }

  async fn entries(&self, keys: &[LedgerKey]) -> Result<Vec<LedgerEntryData>> {
    let keys = keys
      .iter()
      .map(|key| Ok(STANDARD.encode(key.to_xdr(Limits::none())?)));
    let keys = keys.collect::<Result<Vec<String>>>()?;
    let mut failure = Error::Unexpected("no server is named".to_owned());
    for server in &self.servers {
      let answer = server.ask::<Entries>("getLedgerEntries", json!({"keys": keys}));
      match timeout(PATIENCE, answer).await {
        Ok(Ok(answer)) => return answer.entries.iter().map(read).collect(),
        Ok(Err(error)) => failure = error,
        Err(_) => failure = Error::Unexpected("no server answered in time".to_owned()),
      }
    }
    Err(failure)
  }

  fn learn(&self, entry: LedgerEntryData, known: &mut Known) {
    match entry {
      LedgerEntryData::ContractData(data) => {
        if let (ScAddress::Contract(id), ScVal::ContractInstance(instance)) =
          (&data.contract, &data.val)
        {
          let contract = contract_of(instance);
          self.contracts.put(id.0.0, contract.clone(), A_DAY);
          known.contracts.insert(id.0.0, contract);
        }
      }
      LedgerEntryData::ContractCode(code) => {
        let hash = code.hash.0;
        // code that cannot be read has no names, now and later
        let code = Code::read(code.code.as_slice()).unwrap_or_default();
        self.codes.put(hash, code.clone(), A_DAY);
        known.codes.insert(hash, code);
      }
      LedgerEntryData::Account(_)
      | LedgerEntryData::Trustline(_)
      | LedgerEntryData::Offer(_)
      | LedgerEntryData::Data(_)
      | LedgerEntryData::ClaimableBalance(_)
      | LedgerEntryData::LiquidityPool(_)
      | LedgerEntryData::ConfigSetting(_)
      | LedgerEntryData::Ttl(_) => {}
    }
  }
}

fn read(entry: &Entry) -> Result<LedgerEntryData> {
  let raw = STANDARD.decode(&entry.xdr);
  let raw = raw.map_err(|_| Error::Unexpected("an entry is no base64".to_owned()))?;
  Ok(LedgerEntryData::from_xdr(&raw, xdr_limits(&raw))?)
}

fn instance_key(contract: [u8; 32]) -> LedgerKey {
  LedgerKey::ContractData(LedgerKeyContractData {
    contract: ScAddress::Contract(ContractId(Hash(contract))),
    key: ScVal::LedgerKeyContractInstance,
    durability: ContractDataDurability::Persistent,
  })
}

fn contract_of(instance: &ScContractInstance) -> Contract {
  Contract {
    runs: match &instance.executable {
      ContractExecutable::Wasm(hash) => Runs::Code(hash.0),
      ContractExecutable::StellarAsset => Runs::Asset,
      ContractExecutable::ExternalRef(_) => Runs::Borrowed,
    },
    unit: instance.storage.as_ref().and_then(unit),
  }
}

// where contracts made with the usual tools keep it
fn unit(storage: &ScMap) -> Option<Unit> {
  let ScVal::Map(Some(metadata)) = field(storage, b"METADATA")? else {
    return None;
  };
  let decimals = field(metadata, b"decimal").or_else(|| field(metadata, b"decimals"));
  let ScVal::U32(decimals) = decimals? else {
    return None;
  };
  let symbol = match field(metadata, b"symbol") {
    Some(ScVal::String(symbol)) => String::from_utf8(symbol.0.to_vec()).ok(),
    Some(_) | None => None,
  };
  let is_short = |symbol: &String| (1..=LONGEST_SYMBOL).contains(&symbol.len());
  (*decimals <= MOST_DECIMALS).then(|| Unit {
    decimals: *decimals,
    symbol: symbol.filter(is_short),
  })
}

fn field<'a>(map: &'a ScMap, name: &[u8]) -> Option<&'a ScVal> {
  let is_named = |key: &ScVal| matches!(key, ScVal::Symbol(key) if key.0.as_slice() == name);
  let entry = map.iter().find(|entry| is_named(&entry.key));
  entry.map(|entry| &entry.val)
}
