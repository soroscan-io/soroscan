//! Who signed a transaction, and with what kind of signature.

use sha2::{Digest, Sha256};
use stellar_xdr::{
  DecoratedSignature, FeeBumpTransactionInnerTx, OperationBody, ScAddress, ScVal,
  SorobanAddressCredentials, SorobanCredentials, SorobanDelegateSignature, TransactionEnvelope,
};

use super::code::Check;
use crate::history::envelope::Envelope;
use crate::history::model::Address;

const SHORT: usize = 64; // of every kind that a quantum computer could forge
const ML_DSA: [(Check, usize); 3] = [
  (Check::MlDsa44, 2420),
  (Check::MlDsa65, 3309),
  (Check::MlDsa87, 4627),
];

// a passkey signs these together with the challenge
const PASSKEY: &[u8] = b"authenticator_data";
// how smart accounts name what they are given
const LABELS: [(&[u8], Check); 4] = [
  (b"ed25519", Check::Ed25519),
  (b"secp256k1", Check::Secp256k1),
  (b"secp256r1", Check::Secp256r1),
  (PASSKEY, Check::Secp256r1),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
  Of(Check),
  /// The secret behind a hash that the account named before.
  HashX,
  Unknown,
}

impl Kind {
  pub fn name(self) -> &'static str {
    match self {
      Self::Of(Check::Ed25519) => "ed25519",
      Self::Of(Check::Secp256k1) => "secp256k1",
      Self::Of(Check::Secp256r1) => "secp256r1",
      Self::Of(Check::MlDsa44) => "ml_dsa_44",
      Self::Of(Check::MlDsa65) => "ml_dsa_65",
      Self::Of(Check::MlDsa87) => "ml_dsa_87",
      Self::HashX => "hash_x",
      Self::Unknown => "unknown",
    }
  }

  /// None when nobody can say.
  pub fn is_post_quantum(self) -> Option<bool> {
    match self {
      Self::Of(Check::MlDsa44 | Check::MlDsa65 | Check::MlDsa87) => Some(true),
      Self::Of(Check::Ed25519 | Check::Secp256k1 | Check::Secp256r1) => Some(false),
      Self::HashX | Self::Unknown => None,
    }
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signature {
  /// None for a key that the transaction does not name.
  pub signer: Option<String>,
  pub proof: Proof,
}

/// What is known without the code of the contracts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Proof {
  Known(Kind),
  /// What a contract account was given, which means what its code makes of it.
  ForCode {
    /// Of the longest bytes in it.
    length: usize,
    label: Option<Check>,
  },
}

impl Proof {
  /// `checks` are the ones that the code of the transaction can use. A contract
  /// takes any bytes, so their number alone proves nothing.
  pub fn kind(&self, checks: &[Check]) -> Kind {
    let (length, label) = match self {
      Self::Known(kind) => return *kind,
      Self::ForCode { length, label } => (*length, *label),
    };
    // the key can stand in the same bytes, unless they are exactly a signature
    let is_exact = ML_DSA.iter().any(|(_, size)| length == *size);
    let post_quantum = ML_DSA
      .iter()
      .filter(|(_, size)| length == *size || (length > *size && !is_exact));
    let post_quantum = post_quantum.map(|(check, _)| *check);
    let short = [Check::Ed25519, Check::Secp256k1, Check::Secp256r1];
    let short = short.into_iter().filter(|check| match label {
      Some(label) => *check == label,
      None => length == SHORT,
    });
    let mut possible = post_quantum
      .chain(short)
      .filter(|check| checks.contains(check));
    match (possible.next(), possible.next()) {
      (Some(check), None) => Kind::Of(check),
      (None, _) | (Some(_), Some(_)) => Kind::Unknown,
    }
  }
}

/// Those of the envelope first, then those that contracts asked for.
pub fn signatures(raw: &TransactionEnvelope, envelope: &Envelope<'_>) -> Vec<Signature> {
  let mut accounts = vec![envelope.fee_payer, envelope.source];
  let sources = envelope.operations.iter();
  accounts
    .extend(sources.filter_map(|operation| operation.source_account.as_ref().map(Address::from)));
  let on_envelope = |signature: &DecoratedSignature| on_envelope(signature, &accounts);
  let mut found: Vec<Signature> = match raw {
    TransactionEnvelope::TxV0(envelope) => envelope.signatures.iter().map(on_envelope).collect(),
    TransactionEnvelope::Tx(envelope) => envelope.signatures.iter().map(on_envelope).collect(),
    TransactionEnvelope::TxFeeBump(envelope) => {
      let FeeBumpTransactionInnerTx::Tx(inner) = &envelope.tx.inner_tx;
      let all = envelope.signatures.iter().chain(inner.signatures.iter());
      all.map(on_envelope).collect()
    }
  };
  for operation in envelope.operations {
    let OperationBody::InvokeHostFunction(call) = &operation.body else {
      continue;
    };
    for entry in call.auth.iter() {
      match &entry.credentials {
        SorobanCredentials::SourceAccount => {} // the envelope has it
        SorobanCredentials::Address(given) | SorobanCredentials::AddressV2(given) => {
          add_given(&mut found, given);
        }
        SorobanCredentials::AddressWithDelegates(given) => {
          add_given(&mut found, &given.address_credentials);
          add_delegates(&mut found, &given.delegates);
        }
      }
    }
  }
  found
}

fn on_envelope(signature: &DecoratedSignature, accounts: &[Address]) -> Signature {
  let bytes = signature.signature.0.as_slice();
  let hint = signature.hint.0;
  let hash = Sha256::digest(bytes);
  if hash.ends_with(&hint) {
    return Signature {
      signer: None,
      proof: Proof::Known(Kind::HashX),
    };
  }
  let signer = accounts.iter().find(|account| match account {
    Address::Account(key) => key.ends_with(&hint),
    Address::Contract(_) | Address::Pool(_) => false,
  });
  Signature {
    signer: signer.map(ToString::to_string),
    proof: Proof::Known(Kind::Of(Check::Ed25519)),
  }
}

fn add_delegates(found: &mut Vec<Signature>, delegates: &[SorobanDelegateSignature]) {
  for delegate in delegates {
    add(found, &delegate.address, &delegate.signature);
    add_delegates(found, &delegate.nested_delegates);
  }
}

fn add_given(found: &mut Vec<Signature>, given: &SorobanAddressCredentials) {
  add(found, &given.address, &given.signature);
}

fn add(found: &mut Vec<Signature>, address: &ScAddress, value: &ScVal) {
  let signer = Some(address.to_string());
  if let ScAddress::Account(_) = address {
    // the network itself checks these, and knows no other kind for them
    found.push(Signature {
      signer,
      proof: Proof::Known(Kind::Of(Check::Ed25519)),
    });
    return;
  }
  let mut parts = Vec::new();
  add_parts(&mut parts, value);
  found.extend(parts.into_iter().map(|part| Signature {
    signer: signer.clone(),
    proof: Proof::ForCode {
      length: part.length,
      label: part.label,
    },
  }));
}

// an account with many signers is given a list, or a map by signer; names
// mean the fields of only one
fn add_parts(parts: &mut Vec<Given>, value: &ScVal) {
  let is_name = |value: &ScVal| matches!(value, ScVal::Symbol(_));
  if let ScVal::Vec(Some(values)) = value
    && values.first().is_some_and(|first| !is_name(first))
  {
    values.iter().for_each(|value| add_parts(parts, value));
  } else if let ScVal::Map(Some(entries)) = value
    && entries.first().is_some_and(|first| !is_name(&first.key))
  {
    parts.extend(entries.iter().map(|entry| {
      let mut part = Given::default();
      part.collect(&entry.key);
      part.collect(&entry.val);
      part
    }));
  } else {
    let mut part = Given::default();
    part.collect(value);
    parts.push(part);
  }
}

#[derive(Default)]
struct Given {
  length: usize,
  label: Option<Check>,
}

impl Given {
  fn collect(&mut self, value: &ScVal) {
    match value {
      ScVal::Bytes(bytes) => {
        self.length = self.length.max(bytes.0.len());
        let mut windows = bytes.0.as_slice().windows(PASSKEY.len());
        if windows.any(|window| window == PASSKEY) {
          self.label = Some(Check::Secp256r1);
        }
      }
      ScVal::Symbol(name) => {
        let is_same = |label: &[u8]| name.0.as_slice().eq_ignore_ascii_case(label);
        let named = LABELS.iter().find(|(label, _)| is_same(label));
        self.label = named.map(|(_, check)| *check).or(self.label);
      }
      ScVal::Vec(Some(values)) => values.iter().for_each(|value| self.collect(value)),
      ScVal::Map(Some(entries)) => {
        for entry in entries.iter() {
          self.collect(&entry.key);
          self.collect(&entry.val);
        }
      }
      ScVal::Bool(_)
      | ScVal::Void
      | ScVal::Error(_)
      | ScVal::U32(_)
      | ScVal::I32(_)
      | ScVal::U64(_)
      | ScVal::I64(_)
      | ScVal::Timepoint(_)
      | ScVal::Duration(_)
      | ScVal::U128(_)
      | ScVal::I128(_)
      | ScVal::U256(_)
      | ScVal::I256(_)
      | ScVal::String(_)
      | ScVal::Vec(None)
      | ScVal::Map(None)
      | ScVal::Address(_)
      | ScVal::ContractInstance(_)
      | ScVal::LedgerKeyContractInstance
      | ScVal::LedgerKeyNonce(_)
      | ScVal::ExecutableTag(_) => {}
    }
  }
}

/// Whether any contract account signed, so that code decides what it was.
pub fn need_code(signatures: &[Signature]) -> bool {
  let is_for_code = |signature: &Signature| matches!(signature.proof, Proof::ForCode { .. });
  signatures.iter().any(is_for_code)
}
