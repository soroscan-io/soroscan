//! What one ledger says about post-quantum signatures.

use std::collections::{BTreeMap, BTreeSet};

use jiff::Timestamp;
use stellar_xdr::{
  ContractExecutable, HostFunction, LedgerCloseMeta, LedgerEntry, LedgerEntryChange,
  LedgerEntryData, OperationBody, ScAddress, ScVal, SorobanAuthorizationEntry, SorobanCredentials,
  TransactionMeta, TransactionMetaV4,
};

use crate::error::{Error, Result, ledger_error};
use crate::extract::{is_success, moment, transactions};
use crate::history::envelope::{Envelope, envelopes};
use crate::history::ledger::verify_known;
use crate::history::model::Address;
use crate::network::Network;
use crate::transaction::code::{Check, Code};
use crate::transaction::reading::code_of;
use crate::transaction::signatures::{Kind, Proof, given_by};
use crate::verify::{header_entry, previous_hash};

/// No contract could check such a signature before this ledger, the first of
/// protocol 30.
pub const FIRST_LEDGER: u32 = 65_633_432;

/// Something that contract accounts signed with, and that the network accepted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Given {
  pub tx_hash: [u8; 32],
  /// Counts such signatures of a transaction from 0.
  pub place: i16,
  pub account: [u8; 32],
  /// What the transaction called, unless it made a new contract.
  pub called: Option<([u8; 32], String)>,
  proof: Proof,
  /// Hashes of the code that could check it.
  codes: Vec<[u8; 32]>,
}

impl Given {
  pub fn codes(&self) -> impl Iterator<Item = &[u8]> {
    self.codes.iter().map(<[u8; 32]>::as_slice)
  }

  /// `checks` are the post-quantum ones of the codes that have any. None when
  /// no code could check such a signature here.
  pub fn kind(&self, checks: &BTreeMap<[u8; 32], Vec<Check>>) -> Option<Kind> {
    let own = self.codes.iter().filter_map(|code| checks.get(code));
    let mut possible: Vec<Check> = own.flatten().copied().collect();
    if possible.is_empty() {
      return None;
    }
    // the codes may be able to check any of these too
    possible.extend([Check::Ed25519, Check::Secp256k1, Check::Secp256r1]);
    Some(self.proof.kind(&possible))
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
  pub sequence: u32,
  pub hash: [u8; 32],
  pub previous_hash: [u8; 32],
  pub closed_at: Timestamp,
  /// Code that appeared and can check post-quantum signatures.
  pub codes: BTreeMap<[u8; 32], Vec<Check>>,
  /// The code that each contract runs which was written; None for one without
  /// code of its own.
  pub runs: BTreeMap<[u8; 32], Option<[u8; 32]>>,
  pub given: Vec<Given>,
}

impl Found {
  /// Fails when the ledger does not pass its checks.
  pub fn read(sequence: u32, ledger: &LedgerCloseMeta) -> Result<Self> {
    let mut found = Self {
      sequence,
      hash: verify_known(sequence, ledger)?,
      previous_hash: previous_hash(ledger),
      closed_at: moment(header_entry(ledger).header.scp_value.close_time.0)?,
      codes: BTreeMap::new(),
      runs: BTreeMap::new(),
      given: Vec::new(),
    };
    let mut accepted = BTreeMap::new();
    for (pair, meta) in transactions(ledger) {
      let TransactionMeta::V4(meta) = meta else {
        let reason = format!("meta {} is of an older protocol", meta.name());
        return Err(ledger_error(sequence, reason));
      };
      let mut used = BTreeSet::new();
      for change in changes(meta) {
        found.learn(change, &mut used)?;
      }
      if is_success(&pair.result.result) && !used.is_empty() {
        accepted.insert(pair.transaction_hash.0, used);
      }
    }
    if accepted.is_empty() {
      return Ok(found);
    }
    for raw in envelopes(ledger) {
      let envelope = Envelope::open(Network::Mainnet, raw)?;
      if let Some(used) = accepted.remove(&envelope.hash) {
        found.signed(&envelope, &used)?;
      }
    }
    // such as in a ledger of another network
    if !accepted.is_empty() {
      return Err(ledger_error(sequence, "a result has no transaction"));
    }
    Ok(found)
  }

  fn learn(
    &mut self,
    change: &LedgerEntryChange,
    used: &mut BTreeSet<(ScAddress, i64)>,
  ) -> Result<()> {
    let written: &LedgerEntry = match change {
      LedgerEntryChange::Created(entry)
      | LedgerEntryChange::Updated(entry)
      | LedgerEntryChange::Restored(entry) => entry,
      LedgerEntryChange::State(_) | LedgerEntryChange::Removed(_) => return Ok(()),
    };
    match &written.data {
      LedgerEntryData::ContractCode(entry) => {
        let code = Code::read(entry.code.as_slice()).ok_or_else(|| {
          let reason = format!("code {} cannot be read", entry.hash);
          ledger_error(self.sequence, reason)
        })?;
        let mut checks = code.checks;
        checks.retain(|check| check.is_post_quantum());
        if !checks.is_empty() {
          self.codes.insert(entry.hash.0, checks);
        }
      }
      LedgerEntryData::ContractData(data) => match (&data.contract, &data.key, &data.val) {
        (
          ScAddress::Contract(id),
          ScVal::LedgerKeyContractInstance,
          ScVal::ContractInstance(run),
        ) => {
          let code = match &run.executable {
            ContractExecutable::Wasm(hash) => Some(hash.0),
            ContractExecutable::StellarAsset | ContractExecutable::ExternalRef(_) => None,
          };
          self.runs.insert(id.0.0, code);
        }
        // the network writes it once it has accepted what the address signed
        (address, ScVal::LedgerKeyNonce(key), _) => {
          used.insert((address.clone(), key.nonce));
        }
        _ => {}
      },
      LedgerEntryData::Account(_)
      | LedgerEntryData::Trustline(_)
      | LedgerEntryData::Offer(_)
      | LedgerEntryData::Data(_)
      | LedgerEntryData::ClaimableBalance(_)
      | LedgerEntryData::LiquidityPool(_)
      | LedgerEntryData::ConfigSetting(_)
      | LedgerEntryData::Ttl(_) => {}
    }
    Ok(())
  }

  fn signed(&mut self, envelope: &Envelope<'_>, used: &BTreeSet<(ScAddress, i64)>) -> Result<()> {
    let mut place = 0_i16;
    for operation in envelope.operations {
      let OperationBody::InvokeHostFunction(call) = &operation.body else {
        continue;
      };
      let called = match &call.host_function {
        HostFunction::InvokeContract(call) => match Address::of(&call.contract_address) {
          Some(Address::Contract(id)) => Some((id, call.function_name.0.to_utf8_string_lossy())),
          Some(Address::Account(_) | Address::Pool(_)) | None => None,
        },
        HostFunction::CreateContract(_)
        | HostFunction::UploadContractWasm(_)
        | HostFunction::CreateContractV2(_) => None,
      };
      for entry in call.auth.iter().filter(|entry| is_used(entry, used)) {
        for (address, proof) in given_by(entry) {
          let ScAddress::Contract(account) = address else {
            continue;
          };
          if !proof.may_be_post_quantum() {
            continue;
          }
          let keys = envelope
            .footprint
            .map(|keys| keys.read_only.iter().chain(keys.read_write.iter()));
          self.given.push(Given {
            tx_hash: envelope.hash,
            place,
            account: account.0.0,
            called: called.clone(),
            proof,
            codes: keys.into_iter().flatten().filter_map(code_of).collect(),
          });
          place = place
            .checked_add(1)
            .ok_or_else(|| Error::Unexpected("a transaction has too many signatures".to_owned()))?;
        }
      }
    }
    Ok(())
  }
}

fn changes(meta: &TransactionMetaV4) -> impl Iterator<Item = &LedgerEntryChange> {
  let of_operations = meta
    .operations
    .iter()
    .flat_map(|operation| operation.changes.iter());
  let around = meta.tx_changes_before.iter();
  around
    .chain(of_operations)
    .chain(meta.tx_changes_after.iter())
}

/// Whether the network took it. Anybody can add more to a transaction, which it
/// then leaves aside.
fn is_used(entry: &SorobanAuthorizationEntry, used: &BTreeSet<(ScAddress, i64)>) -> bool {
  let given = match &entry.credentials {
    SorobanCredentials::SourceAccount => return false,
    SorobanCredentials::Address(given) | SorobanCredentials::AddressV2(given) => given,
    SorobanCredentials::AddressWithDelegates(given) => &given.address_credentials,
  };
  used.contains(&(given.address.clone(), given.nonce))
}
