//! Who signed a transaction, and with what kind of signature.

use sha2::{Digest, Sha256};
use stellar_xdr::{
  DecoratedSignature, FeeBumpTransactionInnerTx, OperationBody, ReadXdr, ScAddress, ScVal,
  SorobanAuthorizationEntry, SorobanCredentials, SorobanDelegateSignature, TransactionEnvelope,
};

use super::code::Check;
use crate::history::envelope::Envelope;
use crate::history::model::Address;
use crate::lake::xdr_limits;

const SHORT: usize = 64; // of every kind that a quantum computer could forge
// the size of a signature and of the key that checks it
const ML_DSA: [(Check, usize, usize); 3] = [
  (Check::MlDsa44, 2420, 1312),
  (Check::MlDsa65, 3309, 1952),
  (Check::MlDsa87, 4627, 2592),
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
      Self::Of(check) => check.name(),
      Self::HashX => "hash_x",
      Self::Unknown => "unknown",
    }
  }

  /// None when nobody can say.
  pub fn is_post_quantum(self) -> Option<bool> {
    match self {
      Self::Of(check) => Some(check.is_post_quantum()),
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
  /// Whether it is long enough. Only code can tell what it is.
  pub fn may_be_post_quantum(&self) -> bool {
    match self {
      Self::Known(_) => false,
      Self::ForCode { length, .. } => ML_DSA.iter().any(|(_, size, _)| length >= size),
    }
  }

  /// `checks` are the ones that the code of the transaction can use. A contract
  /// takes any bytes, so their number alone proves nothing.
  pub fn kind(&self, checks: &[Check]) -> Kind {
    let (length, label) = match self {
      Self::Known(kind) => return *kind,
      Self::ForCode { length, label } => (*length, *label),
    };
    // the key can stand in the same bytes
    let post_quantum = ML_DSA
      .iter()
      .find(|(_, size, key)| length == *size || length == size.saturating_add(*key));
    // a passkey can also sign with a post-quantum key, so this goes before its label
    if let Some((check, ..)) = post_quantum
      && checks.contains(check)
    {
      return Kind::Of(*check);
    }
    // so long that one can be in it, in a form that is not known here
    let may_hide_one = ML_DSA
      .iter()
      .any(|(check, size, _)| length >= *size && checks.contains(check));
    if may_hide_one {
      return Kind::Unknown;
    }
    let short = [Check::Ed25519, Check::Secp256k1, Check::Secp256r1];
    let mut possible = short.into_iter().filter(|check| {
      let fits = label.map_or(length == SHORT, |label| *check == label);
      fits && checks.contains(check)
    });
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
    let given = call.auth.iter().flat_map(given_by);
    found.extend(given.map(|(address, proof)| Signature {
      signer: Some(address.to_string()),
      proof,
    }));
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

/// What each address gave to agree to a part of the transaction, beside the
/// signatures of the envelope.
pub fn given_by(entry: &SorobanAuthorizationEntry) -> Vec<(&ScAddress, Proof)> {
  let mut found = Vec::new();
  match &entry.credentials {
    SorobanCredentials::SourceAccount => {} // the envelope has it
    SorobanCredentials::Address(given) | SorobanCredentials::AddressV2(given) => {
      add(&mut found, &given.address, &given.signature);
    }
    SorobanCredentials::AddressWithDelegates(given) => {
      let own = &given.address_credentials;
      add(&mut found, &own.address, &own.signature);
      add_delegates(&mut found, &given.delegates);
    }
  }
  found
}

fn add_delegates<'a>(
  found: &mut Vec<(&'a ScAddress, Proof)>,
  delegates: &'a [SorobanDelegateSignature],
) {
  for delegate in delegates {
    add(found, &delegate.address, &delegate.signature);
    add_delegates(found, &delegate.nested_delegates);
  }
}

fn add<'a>(found: &mut Vec<(&'a ScAddress, Proof)>, address: &'a ScAddress, value: &ScVal) {
  if let ScAddress::Account(_) = address {
    // the network itself checks these, and knows no other kind for them
    found.push((address, Proof::Known(Kind::Of(Check::Ed25519))));
    return;
  }
  let mut parts = Vec::new();
  add_parts(&mut parts, value);
  found.extend(parts.into_iter().map(|part| {
    let proof = Proof::ForCode {
      length: part.length,
      label: part.label,
    };
    (address, proof)
  }));
}

// an account with many signers is given a list, or a map by signer, which can
// also stand in a field beside others; other names mean the fields of only one
fn add_parts(parts: &mut Vec<Given>, value: &ScVal) {
  let is_name = |value: &ScVal| matches!(value, ScVal::Symbol(_));
  let is_by_signer = |value: &ScVal| {
    matches!(value, ScVal::Map(Some(entries))
      if entries.first().is_some_and(|first| !is_name(&first.key)))
  };
  if let ScVal::Vec(Some(values)) = value
    && values.first().is_some_and(|first| !is_name(first))
  {
    values.iter().for_each(|value| add_parts(parts, value));
  } else if let ScVal::Map(Some(entries)) = value
    && is_by_signer(value)
  {
    parts.extend(entries.iter().map(|entry| {
      let mut part = Given::default();
      part.collect(&entry.key);
      part.collect(&entry.val);
      part
    }));
  } else if let ScVal::Map(Some(fields)) = value
    && fields.iter().any(|field| is_by_signer(&field.val))
  {
    let signers = fields.iter().filter(|field| is_by_signer(&field.val));
    signers.for_each(|field| add_parts(parts, &field.val));
  } else {
    let mut part = Given::default();
    part.collect(value);
    parts.push(part);
  }
}

// some accounts are given the fields of a signature packed into bytes
fn packed(bytes: &[u8]) -> Option<ScVal> {
  let value = ScVal::from_xdr(bytes, xdr_limits(bytes)).ok()?;
  matches!(value, ScVal::Map(Some(_)) | ScVal::Vec(Some(_))).then_some(value)
}

#[derive(Default)]
struct Given {
  length: usize,
  label: Option<Check>,
}

impl Given {
  fn collect(&mut self, value: &ScVal) {
    self.add(value, true);
  }

  // `may_open` ends it after one packet, however many somebody puts into another
  fn add(&mut self, value: &ScVal, may_open: bool) {
    match value {
      ScVal::Bytes(bytes) => {
        if may_open && let Some(value) = packed(bytes.0.as_slice()) {
          self.add(&value, false);
          return;
        }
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
      ScVal::Vec(Some(values)) => values.iter().for_each(|value| self.add(value, may_open)),
      ScVal::Map(Some(entries)) => {
        for entry in entries.iter() {
          self.add(&entry.key, may_open);
          self.add(&entry.val, may_open);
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
