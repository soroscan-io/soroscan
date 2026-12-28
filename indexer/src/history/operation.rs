use sha2::{Digest, Sha256};
use stellar_xdr::{
  AccountMergeResult, AllowTrustOp, Asset, AssetCode, ChangeTrustAsset, ClaimableBalanceEntry,
  Claimant, ContractIdPreimage, HostFunction, InflationResult, InvokeHostFunctionOp,
  LedgerEntryChange, LedgerEntryData, LedgerKey, Limits, LiquidityPoolEntryBody,
  LiquidityPoolParameters, OperationBody, OperationResultTr, PathPaymentStrictReceiveOp,
  PathPaymentStrictReceiveResult, PathPaymentStrictSendOp, PathPaymentStrictSendResult, PoolId,
  RevokeSponsorshipOp, ScAddress, SorobanCredentials, SorobanDelegateSignature, WriteXdr,
};

use crate::error::{Error, Result};
use crate::history::claims::{Claim, claims};
use crate::history::events::{Movement, contract_of};
use crate::history::model::{Address, Amount, Kind, Side, Token};
use crate::history::sums::Total;
use crate::network::Network;

/// An operation together with what it did.
pub struct Step<'a> {
  pub source: Address,
  pub body: &'a OperationBody,
  /// None in a failed transaction, where every operation is undone.
  pub outcome: Option<Outcome<'a>>,
}

pub struct Outcome<'a> {
  pub result: &'a OperationResultTr,
  pub changes: &'a [LedgerEntryChange],
  pub movements: Vec<Movement>,
}

/// The part of a row that one operation can fill.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deed {
  pub kind: Kind,
  pub other: Option<Address>,
  pub sent: Option<Side>,
  pub received: Option<Side>,
}

impl Deed {
  fn of(kind: Kind) -> Self {
    Self {
      kind,
      other: None,
      sent: None,
      received: None,
    }
  }

  fn with(kind: Kind, other: impl Into<Address>) -> Self {
    Self {
      other: Some(other.into()),
      ..Self::of(kind)
    }
  }

  fn sending(self, side: Side) -> Self {
    Self {
      sent: Some(side),
      ..self
    }
  }

  fn receiving(self, side: Side) -> Self {
    Self {
      received: Some(side),
      ..self
    }
  }

  pub fn has_token(&self) -> bool {
    self.sent.is_some() || self.received.is_some()
  }
}

/// Describes an operation by what it did, or by what it asked for when the
/// transaction failed.
pub fn deed(step: &Step<'_>) -> Result<Deed> {
  let outcome = step.outcome.as_ref();
  let deed = match step.body {
    OperationBody::CreateAccount(op) => Deed::with(Kind::CreateAccount, &op.destination)
      .sending(Side::known(Token::Native, op.starting_balance)),
    OperationBody::Payment(op) => {
      Deed::with(Kind::Payment, &op.destination).sending(Side::known(&op.asset, op.amount))
    }
    OperationBody::PathPaymentStrictReceive(op) => receiving_path(op, outcome)?,
    OperationBody::PathPaymentStrictSend(op) => sending_path(op, outcome)?,
    OperationBody::ManageSellOffer(op) => offer(&op.selling, &op.buying, outcome),
    OperationBody::ManageBuyOffer(op) => offer(&op.selling, &op.buying, outcome),
    OperationBody::CreatePassiveSellOffer(op) => offer(&op.selling, &op.buying, outcome),
    OperationBody::ChangeTrust(op) => trust_line(&op.line, op.limit)?,
    OperationBody::AllowTrust(op) => Deed::with(Kind::AllowTrust, &op.trustor)
      .sending(Side::unknown(allowed_token(op, step.source))),
    OperationBody::SetTrustLineFlags(op) => {
      Deed::with(Kind::SetTrustLineFlags, &op.trustor).sending(Side::unknown(&op.asset))
    }
    OperationBody::AccountMerge(destination) => {
      Deed::with(Kind::AccountMerge, destination).sending(merged_balance(outcome)?)
    }
    OperationBody::Inflation => Deed::of(Kind::Inflation).sending(paid_out(outcome)?),
    OperationBody::CreateClaimableBalance(op) => Deed {
      other: op.claimants.first().map(claimant),
      ..Deed::of(Kind::CreateClaimableBalance).sending(Side::known(&op.asset, op.amount))
    },
    OperationBody::ClaimClaimableBalance(_) => Deed {
      received: emptied_balance(outcome)?,
      ..Deed::of(Kind::ClaimClaimableBalance)
    },
    OperationBody::Clawback(op) => {
      Deed::with(Kind::Clawback, &op.from).receiving(Side::known(&op.asset, op.amount))
    }
    OperationBody::ClawbackClaimableBalance(_) => Deed {
      received: emptied_balance(outcome)?,
      ..Deed::of(Kind::Clawback)
    },
    OperationBody::LiquidityPoolDeposit(op) => {
      pool_change(Kind::PoolDeposit, &op.liquidity_pool_id, outcome)?
    }
    OperationBody::LiquidityPoolWithdraw(op) => {
      pool_change(Kind::PoolWithdraw, &op.liquidity_pool_id, outcome)?
    }
    OperationBody::InvokeHostFunction(op) => host_function(op, step.source, outcome)?,
    OperationBody::ExtendFootprintTtl(_) => Deed::of(Kind::Extend),
    OperationBody::RestoreFootprint(_) => Deed::of(Kind::Restore),
    OperationBody::SetOptions(_) => Deed::of(Kind::SetOptions),
    OperationBody::ManageData(_) => Deed::of(Kind::ManageData),
    OperationBody::BumpSequence(_) => Deed::of(Kind::BumpSequence),
    OperationBody::BeginSponsoringFutureReserves(op) => {
      Deed::with(Kind::Sponsoring, &op.sponsored_id)
    }
    OperationBody::EndSponsoringFutureReserves => Deed::of(Kind::Sponsoring),
    OperationBody::RevokeSponsorship(op) => Deed {
      other: revoked_owner(op),
      ..Deed::of(Kind::Revoke)
    },
  };
  Ok(deed)
}

fn unexpected(what: &str) -> Error {
  Error::Unexpected(format!("a successful operation has no {what}"))
}

fn receiving_path(op: &PathPaymentStrictReceiveOp, outcome: Option<&Outcome<'_>>) -> Result<Deed> {
  let deed = Deed::with(Kind::PathPayment, &op.destination)
    .receiving(Side::known(&op.dest_asset, op.dest_amount));
  let Some(outcome) = outcome else {
    return Ok(deed.sending(Side::unknown(&op.send_asset)));
  };
  let OperationResultTr::PathPaymentStrictReceive(PathPaymentStrictReceiveResult::Success(result)) =
    outcome.result
  else {
    return Err(unexpected("path payment result"));
  };
  if result.offers.is_empty() {
    return Ok(deed.sending(Side::known(&op.send_asset, result.last.amount)));
  }
  // the claims of the first step come first, and only they take the asset that was sent
  let sent = Token::from(&op.send_asset);
  let amount: i128 = result
    .offers
    .iter()
    .map(Claim::from)
    .take_while(|claim| claim.bought == sent)
    .map(|claim| i128::from(claim.amount_bought))
    .sum();
  Ok(deed.sending(Side::known(sent, amount)))
}

fn sending_path(op: &PathPaymentStrictSendOp, outcome: Option<&Outcome<'_>>) -> Result<Deed> {
  let deed = Deed::with(Kind::PathPayment, &op.destination)
    .sending(Side::known(&op.send_asset, op.send_amount));
  let Some(outcome) = outcome else {
    return Ok(deed.receiving(Side::unknown(&op.dest_asset)));
  };
  let OperationResultTr::PathPaymentStrictSend(PathPaymentStrictSendResult::Success(result)) =
    outcome.result
  else {
    return Err(unexpected("path payment result"));
  };
  Ok(deed.receiving(Side::known(&op.dest_asset, result.last.amount)))
}

fn offer(selling: &Asset, buying: &Asset, outcome: Option<&Outcome<'_>>) -> Deed {
  let claims: Vec<Claim> = outcome
    .map_or(&[][..], |outcome| claims(outcome.result))
    .iter()
    .map(Claim::from)
    .collect();
  let Some(first) = claims.iter().find(|claim| claim.is_trade()) else {
    return Deed::of(Kind::Offer);
  };
  // what the other side bought is what this offer sold
  let sum = |amount: fn(&Claim) -> i64| claims.iter().map(|claim| i128::from(amount(claim))).sum();
  let sold: i128 = sum(|claim| claim.amount_bought);
  let bought: i128 = sum(|claim| claim.amount_sold);
  Deed::with(Kind::Offer, first.seller)
    .sending(Side::known(selling, sold))
    .receiving(Side::known(buying, bought))
}

fn trust_line(line: &ChangeTrustAsset, limit: i64) -> Result<Deed> {
  let token = match line {
    ChangeTrustAsset::Native => Token::Native,
    ChangeTrustAsset::CreditAlphanum4(asset) => Token::from(asset),
    ChangeTrustAsset::CreditAlphanum12(asset) => Token::from(asset),
    ChangeTrustAsset::PoolShare(parameters) => {
      return Ok(Deed::with(Kind::ChangeTrust, pool_of(parameters)?));
    }
  };
  Ok(Deed {
    other: token.issuer(),
    ..Deed::of(Kind::ChangeTrust).sending(Side::known(token, limit))
  })
}

// the id of a pool is the hash of what it trades and at which fee
fn pool_of(parameters: &LiquidityPoolParameters) -> Result<Address> {
  let id = Sha256::digest(parameters.to_xdr(Limits::none())?);
  Ok(Address::Pool(id.into()))
}

// this operation gives only a code; the issuer is whoever sends it
fn allowed_token(op: &AllowTrustOp, source: Address) -> Token {
  let (Address::Account(issuer) | Address::Contract(issuer) | Address::Pool(issuer)) = source;
  match &op.asset {
    AssetCode::CreditAlphanum4(code) => Token::Credit4 {
      code: code.0,
      issuer,
    },
    AssetCode::CreditAlphanum12(code) => Token::Credit12 {
      code: code.0,
      issuer,
    },
  }
}

fn merged_balance(outcome: Option<&Outcome<'_>>) -> Result<Side> {
  let Some(outcome) = outcome else {
    return Ok(Side::unknown(Token::Native));
  };
  let OperationResultTr::AccountMerge(AccountMergeResult::Success(balance)) = outcome.result else {
    return Err(unexpected("merged balance"));
  };
  Ok(Side::known(Token::Native, *balance))
}

fn paid_out(outcome: Option<&Outcome<'_>>) -> Result<Side> {
  let Some(outcome) = outcome else {
    return Ok(Side::unknown(Token::Native));
  };
  let OperationResultTr::Inflation(InflationResult::Success(payouts)) = outcome.result else {
    return Err(unexpected("inflation payouts"));
  };
  let sum: i128 = payouts.iter().map(|payout| i128::from(payout.amount)).sum();
  Ok(Side::known(Token::Native, sum))
}

fn emptied_balance(outcome: Option<&Outcome<'_>>) -> Result<Option<Side>> {
  let Some(outcome) = outcome else {
    return Ok(None);
  };
  let balance = outcome
    .changes
    .iter()
    .find_map(balance_before)
    .ok_or_else(|| unexpected("claimable balance"))?;
  Ok(Some(Side::known(&balance.asset, balance.amount)))
}

fn balance_before(change: &LedgerEntryChange) -> Option<&ClaimableBalanceEntry> {
  if let LedgerEntryChange::State(entry) = change
    && let LedgerEntryData::ClaimableBalance(balance) = &entry.data
  {
    return Some(balance);
  }
  None
}

fn pool_change(kind: Kind, pool: &PoolId, outcome: Option<&Outcome<'_>>) -> Result<Deed> {
  let deed = Deed::with(kind, pool);
  let Some(outcome) = outcome else {
    return Ok(deed);
  };
  let mut before = None;
  let mut after = None;
  for change in outcome.changes {
    match change {
      LedgerEntryChange::State(entry) => before = before.or(reserves(&entry.data, pool)),
      LedgerEntryChange::Updated(entry) => after = after.or(reserves(&entry.data, pool)),
      LedgerEntryChange::Created(_)
      | LedgerEntryChange::Removed(_)
      | LedgerEntryChange::Restored(_) => {}
    }
  }
  let (Some([first, second]), Some([first_after, second_after])) = (before, after) else {
    return Err(unexpected("change of the pool"));
  };
  let moved = |before: Reserve<'_>, after: Reserve<'_>| {
    Side::known(before.asset, before.amount.abs_diff(after.amount))
  };
  Ok(
    deed
      .sending(moved(first, first_after))
      .receiving(moved(second, second_after)),
  )
}

#[derive(Clone, Copy)]
struct Reserve<'a> {
  asset: &'a Asset,
  amount: i64,
}

fn reserves<'a>(entry: &'a LedgerEntryData, pool: &PoolId) -> Option<[Reserve<'a>; 2]> {
  let LedgerEntryData::LiquidityPool(entry) = entry else {
    return None;
  };
  if &entry.liquidity_pool_id != pool {
    return None;
  }
  let LiquidityPoolEntryBody::LiquidityPoolConstantProduct(body) = &entry.body;
  Some([
    Reserve {
      asset: &body.params.asset_a,
      amount: body.reserve_a,
    },
    Reserve {
      asset: &body.params.asset_b,
      amount: body.reserve_b,
    },
  ])
}

fn host_function(
  op: &InvokeHostFunctionOp,
  source: Address,
  outcome: Option<&Outcome<'_>>,
) -> Result<Deed> {
  let preimage = match &op.host_function {
    HostFunction::InvokeContract(call) => {
      let deed = Deed {
        other: Address::of(&call.contract_address),
        ..Deed::of(Kind::ContractCall)
      };
      return Ok(match outcome {
        Some(outcome) => balance_of_call(deed, op, source, &outcome.movements),
        None => deed,
      });
    }
    HostFunction::UploadContractWasm(_) => return Ok(Deed::of(Kind::UploadCode)),
    HostFunction::CreateContract(creation) => &creation.contract_id_preimage,
    HostFunction::CreateContractV2(creation) => &creation.contract_id_preimage,
  };
  if outcome.is_none() {
    return Ok(Deed::of(Kind::CreateContract));
  }
  Ok(Deed::with(
    Kind::CreateContract,
    created_contract(preimage)?,
  ))
}

fn created_contract(preimage: &ContractIdPreimage) -> Result<Address> {
  Ok(Address::Contract(contract_of(
    Network::Mainnet,
    preimage.clone(),
  )?))
}

// a wallet that is a contract lets somebody else send its transactions, so
// the source moves nothing and the one who signed does
fn balance_of_call(
  deed: Deed,
  op: &InvokeHostFunctionOp,
  source: Address,
  movements: &[Movement],
) -> Deed {
  let [mut sent, mut received] = balance(movements, source);
  if sent.is_none()
    && received.is_none()
    && let Some(signer) = first_signer(op)
  {
    [sent, received] = balance(movements, signer);
  }
  Deed {
    sent,
    received,
    ..deed
  }
}

// tokens stand in the order of the events that name the account
fn balance(movements: &[Movement], who: Address) -> [Option<Side>; 2] {
  let mut totals: Vec<(Token, Total)> = Vec::new();
  for movement in movements {
    let (gives, takes) = (movement.from == Some(who), movement.to == Some(who));
    if !gives && !takes {
      continue;
    }
    if !totals.iter().any(|(token, _)| *token == movement.token) {
      totals.push((movement.token, Total::default()));
    }
    let known = totals
      .iter_mut()
      .filter(|(token, _)| *token == movement.token);
    for (_, total) in known {
      if gives {
        total.subtract(movement.amount);
      }
      if takes {
        total.add(movement.amount);
      }
    }
  }
  let sent = totals.iter().find(|(_, total)| total.is_negative());
  let received = totals.iter().find(|(_, total)| total.is_positive());
  [
    sent.map(|(token, total)| side(*token, total.negated())),
    received.map(|(token, total)| side(*token, *total)),
  ]
}

fn side(token: Token, total: Total) -> Side {
  Side {
    token,
    amount: total.fitting().map_or(Amount::TooLarge, Amount::Known),
  }
}

/// Adds the accounts an operation names besides its source, and those that
/// signed for it.
pub fn add_named(body: &OperationBody, accounts: &mut Vec<Address>) {
  match body {
    OperationBody::CreateAccount(op) => accounts.push((&op.destination).into()),
    OperationBody::Payment(op) => accounts.push((&op.destination).into()),
    OperationBody::PathPaymentStrictReceive(op) => accounts.push((&op.destination).into()),
    OperationBody::PathPaymentStrictSend(op) => accounts.push((&op.destination).into()),
    OperationBody::AllowTrust(op) => accounts.push((&op.trustor).into()),
    OperationBody::SetTrustLineFlags(op) => accounts.push((&op.trustor).into()),
    OperationBody::AccountMerge(destination) => accounts.push(destination.into()),
    OperationBody::CreateClaimableBalance(op) => {
      accounts.extend(op.claimants.iter().map(claimant));
    }
    OperationBody::Clawback(op) => accounts.push((&op.from).into()),
    OperationBody::BeginSponsoringFutureReserves(op) => accounts.push((&op.sponsored_id).into()),
    OperationBody::RevokeSponsorship(op) => accounts.extend(revoked_owner(op)),
    OperationBody::InvokeHostFunction(op) => {
      let signers = op.auth.iter().flat_map(|entry| signers(&entry.credentials));
      accounts.extend(signers.filter_map(Address::of));
    }
    OperationBody::ManageSellOffer(_)
    | OperationBody::ManageBuyOffer(_)
    | OperationBody::CreatePassiveSellOffer(_)
    | OperationBody::SetOptions(_)
    | OperationBody::ChangeTrust(_)
    | OperationBody::Inflation
    | OperationBody::ManageData(_)
    | OperationBody::BumpSequence(_)
    | OperationBody::ClaimClaimableBalance(_)
    | OperationBody::EndSponsoringFutureReserves
    | OperationBody::ClawbackClaimableBalance(_)
    | OperationBody::LiquidityPoolDeposit(_)
    | OperationBody::LiquidityPoolWithdraw(_)
    | OperationBody::ExtendFootprintTtl(_)
    | OperationBody::RestoreFootprint(_) => {}
  }
}

fn claimant(claimant: &Claimant) -> Address {
  let Claimant::ClaimantTypeV0(claimant) = claimant;
  (&claimant.destination).into()
}

fn revoked_owner(op: &RevokeSponsorshipOp) -> Option<Address> {
  let key = match op {
    RevokeSponsorshipOp::Signer(signer) => return Some((&signer.account_id).into()),
    RevokeSponsorshipOp::LedgerEntry(key) => key,
  };
  match key {
    LedgerKey::Account(key) => Some((&key.account_id).into()),
    LedgerKey::Trustline(key) => Some((&key.account_id).into()),
    LedgerKey::Offer(key) => Some((&key.seller_id).into()),
    LedgerKey::Data(key) => Some((&key.account_id).into()),
    LedgerKey::ClaimableBalance(_)
    | LedgerKey::LiquidityPool(_)
    | LedgerKey::ContractData(_)
    | LedgerKey::ContractCode(_)
    | LedgerKey::ConfigSetting(_)
    | LedgerKey::Ttl(_) => None,
  }
}

fn first_signer(op: &InvokeHostFunctionOp) -> Option<Address> {
  let mut signers = op.auth.iter().flat_map(|entry| signers(&entry.credentials));
  signers.next().and_then(Address::of)
}

// the address that is signed for comes first, then those that sign for it
fn signers(credentials: &SorobanCredentials) -> Vec<&ScAddress> {
  match credentials {
    SorobanCredentials::SourceAccount => Vec::new(),
    SorobanCredentials::Address(credentials) | SorobanCredentials::AddressV2(credentials) => {
      vec![&credentials.address]
    }
    SorobanCredentials::AddressWithDelegates(credentials) => {
      let mut signers = vec![&credentials.address_credentials.address];
      add_delegates(&credentials.delegates, &mut signers);
      signers
    }
  }
}

fn add_delegates<'a>(delegates: &'a [SorobanDelegateSignature], signers: &mut Vec<&'a ScAddress>) {
  for delegate in delegates {
    signers.push(&delegate.address);
    add_delegates(&delegate.nested_delegates, signers);
  }
}
