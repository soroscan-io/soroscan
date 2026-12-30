use std::fmt;

use stellar_strkey::ed25519::PublicKey;
use stellar_strkey::{Contract, LiquidityPool};
use stellar_xdr::{
  AccountId, AlphaNum4, AlphaNum12, Asset, ContractExecutable, ContractId, MuxedAccount, PoolId,
  PublicKey as Key, ScAddress,
};

use crate::error::{Error, Result};

/// Somebody who can take part in a transaction. Muxed forms stand for the
/// account or contract behind them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Address {
  Account([u8; 32]),
  Contract([u8; 32]),
  Pool([u8; 32]),
}

impl Address {
  /// None for a claimable balance: billions exist and each is used twice, so
  /// they are never treated as somebody.
  pub fn of(address: &ScAddress) -> Option<Self> {
    match address {
      ScAddress::Account(account) => Some(account.into()),
      ScAddress::Contract(contract) => Some(contract.into()),
      ScAddress::MuxedAccount(muxed) => Some(Self::Account(muxed.ed25519.0)),
      ScAddress::ClaimableBalance(_) => None,
      ScAddress::LiquidityPool(pool) => Some(pool.into()),
      ScAddress::MuxedContract(muxed) => Some((&muxed.contract_id).into()),
    }
  }

  pub fn is_pool(&self) -> bool {
    matches!(self, Self::Pool(_))
  }
}

impl From<&AccountId> for Address {
  fn from(account: &AccountId) -> Self {
    let Key::PublicKeyTypeEd25519(key) = &account.0;
    Self::Account(key.0)
  }
}

impl From<&MuxedAccount> for Address {
  fn from(account: &MuxedAccount) -> Self {
    match account {
      MuxedAccount::Ed25519(key) => Self::Account(key.0),
      MuxedAccount::MuxedEd25519(muxed) => Self::Account(muxed.ed25519.0),
    }
  }
}

impl From<&ContractId> for Address {
  fn from(contract: &ContractId) -> Self {
    Self::Contract(contract.0.0)
  }
}

impl From<&PoolId> for Address {
  fn from(pool: &PoolId) -> Self {
    Self::Pool(pool.0.0)
  }
}

impl fmt::Display for Address {
  fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
    match self {
      Self::Account(id) => PublicKey(*id).fmt(out),
      Self::Contract(id) => Contract(*id).fmt(out),
      Self::Pool(id) => LiquidityPool(*id).fmt(out),
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Token {
  Native,
  Credit4 { code: [u8; 4], issuer: [u8; 32] },
  Credit12 { code: [u8; 12], issuer: [u8; 32] },
  Contract([u8; 32]),
}

impl Token {
  /// `XLM`, `CODE-ISSUER` or `C...`. A failed transaction can name a code of
  /// any bytes, so this is not always text.
  pub fn name(&self) -> Vec<u8> {
    match self {
      Self::Native => b"XLM".to_vec(),
      Self::Credit4 { code, issuer } => credit_name(code, issuer),
      Self::Credit12 { code, issuer } => credit_name(code, issuer),
      Self::Contract(id) => Address::Contract(*id).to_string().into_bytes(),
    }
  }

  pub fn issuer(&self) -> Option<Address> {
    match self {
      Self::Credit4 { issuer, .. } | Self::Credit12 { issuer, .. } => {
        Some(Address::Account(*issuer))
      }
      Self::Native | Self::Contract(_) => None,
    }
  }
}

fn credit_name(code: &[u8], issuer: &[u8; 32]) -> Vec<u8> {
  let length = code.iter().rposition(|byte| *byte != 0);
  let mut name: Vec<u8> = code
    .iter()
    .take(length.map_or(0, |last| last.saturating_add(1)))
    .copied()
    .collect();
  name.push(b'-');
  name.extend_from_slice(Address::Account(*issuer).to_string().as_bytes());
  name
}

impl From<&AlphaNum4> for Token {
  fn from(asset: &AlphaNum4) -> Self {
    let Key::PublicKeyTypeEd25519(issuer) = &asset.issuer.0;
    Self::Credit4 {
      code: asset.asset_code.0,
      issuer: issuer.0,
    }
  }
}

impl From<&AlphaNum12> for Token {
  fn from(asset: &AlphaNum12) -> Self {
    let Key::PublicKeyTypeEd25519(issuer) = &asset.issuer.0;
    Self::Credit12 {
      code: asset.asset_code.0,
      issuer: issuer.0,
    }
  }
}

impl From<&Asset> for Token {
  fn from(asset: &Asset) -> Self {
    match asset {
      Asset::Native => Self::Native,
      Asset::CreditAlphanum4(asset) => asset.into(),
      Asset::CreditAlphanum12(asset) => asset.into(),
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Amount {
  Known(i128),
  /// A failed transaction leaves open what only its result would tell.
  Unknown,
  /// Outside the range of i128, which only a hostile contract can reach.
  TooLarge,
}

/// One direction of a movement: a token and how much of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Side {
  pub token: Token,
  pub amount: Amount,
}

impl Side {
  pub fn known(token: impl Into<Token>, amount: impl Into<i128>) -> Self {
    Self {
      token: token.into(),
      amount: Amount::Known(amount.into()),
    }
  }

  pub fn unknown(token: impl Into<Token>) -> Self {
    Self {
      token: token.into(),
      amount: Amount::Unknown,
    }
  }
}

macro_rules! kinds {
  ($($kind:ident = $code:literal, $name:literal;)+) => {
    /// What a transaction mainly did. The numbers are stored in files.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
    pub enum Kind {
      $($kind,)+
    }

    impl Kind {
      pub const ALL: &[Self] = &[$(Self::$kind,)+];

      pub fn code(self) -> u8 {
        match self {
          $(Self::$kind => $code,)+
        }
      }

      pub fn from_code(code: u8) -> Option<Self> {
        match code {
          $($code => Some(Self::$kind),)+
          _ => None,
        }
      }

      pub fn name(self) -> &'static str {
        match self {
          $(Self::$kind => $name,)+
        }
      }
    }
  };
}

kinds! {
  CreateAccount = 0, "create_account";
  Payment = 1, "payment";
  PathPayment = 2, "path_payment";
  Offer = 3, "offer";
  ChangeTrust = 4, "change_trust";
  AllowTrust = 5, "allow_trust";
  SetTrustLineFlags = 6, "set_trust_line_flags";
  AccountMerge = 7, "account_merge";
  Inflation = 8, "inflation";
  CreateClaimableBalance = 9, "create_claimable_balance";
  ClaimClaimableBalance = 10, "claim_claimable_balance";
  Clawback = 11, "clawback";
  PoolDeposit = 12, "pool_deposit";
  PoolWithdraw = 13, "pool_withdraw";
  ContractCall = 14, "contract_call";
  CreateContract = 15, "create_contract";
  UploadCode = 16, "upload_code";
  Extend = 17, "extend";
  Restore = 18, "restore";
  SetOptions = 19, "set_options";
  ManageData = 20, "manage_data";
  BumpSequence = 21, "bump_sequence";
  Sponsoring = 22, "sponsoring";
  Revoke = 23, "revoke";
}

/// The line a list shows for a transaction. It describes the main operation:
/// the first one that moved a token, else the first one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
  pub succeeded: bool,
  pub kind: Kind,
  pub operations: u32,
  pub source: Address,
  pub other: Option<Address>,
  pub sent: Option<Side>,
  pub received: Option<Side>,
  pub function: Option<Vec<u8>>,
}

/// A contract that ran in a transaction, with the first function called on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContractUse {
  pub contract: [u8; 32],
  pub function: Vec<u8>,
  /// By the transaction itself and not by another contract. A constructor is
  /// direct too, although its transaction only creates the contract.
  pub direct: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listing {
  Always,
  /// Failed, or offers that traded nothing: only the newest ones of an
  /// account get a row.
  NewestOnly,
}

/// Whose life it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Subject {
  Contract([u8; 32]),
  /// The SHA-256 of the WebAssembly.
  Code([u8; 32]),
}

/// What runs when somebody calls a contract.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Program {
  Wasm([u8; 32]),
  /// The contract of a token, which is built into the network.
  Token,
  /// The code that an entry of another contract names under this tag. The owner
  /// can put another one there without any change of this contract.
  Reference {
    owner: Address,
    tag: Vec<u8>,
  },
}

impl Program {
  pub fn of(executable: &ContractExecutable) -> Result<Self> {
    match executable {
      ContractExecutable::Wasm(code) => Ok(Self::Wasm(code.0)),
      ContractExecutable::StellarAsset => Ok(Self::Token),
      ContractExecutable::ExternalRef(reference) => {
        let owner = Address::of(&reference.executable_owner);
        let nobody = || Error::Unexpected("the owner of a code is nobody".to_owned());
        Ok(Self::Reference {
          owner: owner.ok_or_else(nobody)?,
          tag: reference.tag.0.to_vec(),
        })
      }
    }
  }
}

/// What can happen to a contract or a code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifeKind {
  Uploaded,
  Created,
  Changed,
  Restored,
  Extended,
}

impl LifeKind {
  pub const ALL: [Self; 5] = [
    Self::Uploaded,
    Self::Created,
    Self::Changed,
    Self::Restored,
    Self::Extended,
  ];

  pub fn name(self) -> &'static str {
    match self {
      Self::Uploaded => "uploaded",
      Self::Created => "created",
      Self::Changed => "changed",
      Self::Restored => "restored",
      Self::Extended => "extended",
    }
  }

  pub fn named(name: &str) -> Option<Self> {
    Self::ALL.into_iter().find(|kind| kind.name() == name)
  }
}

/// A turn in the life of a contract or a code. `until` is the last ledger in
/// which it lives.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum LifeEvent {
  Uploaded {
    code: [u8; 32],
    until: u32,
  },
  Created {
    contract: [u8; 32],
    program: Program,
    until: u32,
    /// Whose address that of the contract is made from, when the transaction
    /// names it. Otherwise a contract that ran made this one by itself.
    deployer: Option<Address>,
  },
  Changed {
    contract: [u8; 32],
    program: Program,
    before: Program,
  },
  Restored {
    subject: Subject,
    until: u32,
  },
  Extended {
    subject: Subject,
    until: u32,
  },
}

impl LifeEvent {
  /// In this order the events of a transaction are kept, and each place is
  /// taken once.
  pub fn place(&self) -> (u8, Subject) {
    match self {
      Self::Uploaded { code, .. } => (0, Subject::Code(*code)),
      Self::Created { contract, .. } => (1, Subject::Contract(*contract)),
      Self::Changed { contract, .. } => (2, Subject::Contract(*contract)),
      Self::Restored { subject, .. } => (3, *subject),
      Self::Extended { subject, .. } => (4, *subject),
    }
  }

  pub fn kind(&self) -> LifeKind {
    match self {
      Self::Uploaded { .. } => LifeKind::Uploaded,
      Self::Created { .. } => LifeKind::Created,
      Self::Changed { .. } => LifeKind::Changed,
      Self::Restored { .. } => LifeKind::Restored,
      Self::Extended { .. } => LifeKind::Extended,
    }
  }

  /// Whose life it is about.
  pub fn subject(&self) -> Subject {
    let (_, subject) = self.place();
    subject
  }

  /// Whether the life begins with it.
  pub fn is_origin(&self) -> bool {
    match self {
      Self::Uploaded { .. } | Self::Created { .. } => true,
      Self::Changed { .. } | Self::Restored { .. } | Self::Extended { .. } => false,
    }
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transaction {
  pub hash: [u8; 32],
  /// Hash of the transaction inside a fee bump.
  pub inner_hash: Option<[u8; 32]>,
  /// In stroops, what was paid in the end.
  pub fee: i64,
  pub listing: Listing,
  pub row: Row,
  /// Accounts and contracts that took part, sorted, each once.
  pub accounts: Vec<Address>,
  /// In the order of their first call.
  pub contracts: Vec<ContractUse>,
  /// XDR of the argument list of a direct call.
  pub arguments: Option<Vec<u8>>,
  /// In the order of their places.
  pub lives: Vec<LifeEvent>,
}

impl Transaction {
  /// The contract that it called itself, and the function.
  pub fn called(&self) -> Option<([u8; 32], &[u8])> {
    let function = self.row.function.as_ref()?;
    match self.row.other? {
      Address::Contract(contract) => Some((contract, function)),
      Address::Account(_) | Address::Pool(_) => None,
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn kinds_survive_their_number() {
    for kind in Kind::ALL {
      assert_eq!(Kind::from_code(kind.code()), Some(*kind));
    }
    assert_eq!(Kind::from_code(200), None);
  }

  #[test]
  fn a_token_is_named_without_padding() {
    let issuer = [0; 32];
    let account = Address::Account(issuer).to_string();
    for (code, wanted) in [
      (*b"USDC", "USDC-"),
      (*b"A\0\0\0", "A-"),
      (*b"A\0B\0", "A\0B-"),
      (*b"\0\0\0\0", "-"),
    ] {
      let name = Token::Credit4 { code, issuer }.name();
      assert_eq!(name, format!("{wanted}{account}").into_bytes());
    }
  }
}
