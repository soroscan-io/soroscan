//! What a transaction asked for.

use serde::Serialize;
use serde_json::json;
use serde_json::value::{RawValue, to_raw_value};
use sha2::{Digest, Sha256};
use stellar_xdr::{HostFunction, Memo as Written, OperationBody};

use crate::args::hex;
use crate::error::Result;
use crate::history::model::Address;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Memo {
  #[serde(rename = "type")]
  pub kind: &'static str,
  pub value: String,
}

impl Memo {
  pub fn read(memo: &Written) -> Option<Self> {
    let (kind, value) = match memo {
      Written::None => return None,
      Written::Text(text) => ("text", text.to_utf8_string_lossy()),
      Written::Id(id) => ("id", id.to_string()),
      Written::Hash(hash) => ("hash", hex(&hash.0)),
      Written::Return(hash) => ("return", hex(&hash.0)),
    };
    Some(Self { kind, value })
  }
}

pub struct Operation {
  pub kind: &'static str,
  pub source: String,
  /// What it holds, in the JSON form of XDR. None for a call of a contract,
  /// which is told on its own, and for an operation that holds nothing.
  pub details: Option<Box<RawValue>>,
}

impl Operation {
  pub fn read(operation: &stellar_xdr::Operation, source: Address) -> Result<Self> {
    let own = operation.source_account.as_ref().map(Address::from);
    let (kind, details) = read(&operation.body)?;
    Ok(Self {
      kind,
      source: own.unwrap_or(source).to_string(),
      details,
    })
  }
}

type Read = (&'static str, Option<Box<RawValue>>);

fn read(body: &OperationBody) -> Result<Read> {
  let (kind, details) = match body {
    OperationBody::CreateAccount(op) => ("create_account", to_raw_value(op)?),
    OperationBody::Payment(op) => ("payment", to_raw_value(op)?),
    OperationBody::PathPaymentStrictReceive(op) => {
      ("path_payment_strict_receive", to_raw_value(op)?)
    }
    OperationBody::PathPaymentStrictSend(op) => ("path_payment_strict_send", to_raw_value(op)?),
    OperationBody::ManageSellOffer(op) => ("manage_sell_offer", to_raw_value(op)?),
    OperationBody::ManageBuyOffer(op) => ("manage_buy_offer", to_raw_value(op)?),
    OperationBody::CreatePassiveSellOffer(op) => ("create_passive_sell_offer", to_raw_value(op)?),
    OperationBody::SetOptions(op) => ("set_options", to_raw_value(op)?),
    OperationBody::ChangeTrust(op) => ("change_trust", to_raw_value(op)?),
    OperationBody::AllowTrust(op) => ("allow_trust", to_raw_value(op)?),
    OperationBody::AccountMerge(to) => {
      let details = to_raw_value(&json!({"destination": to}))?;
      ("account_merge", details)
    }
    OperationBody::Inflation => return Ok(("inflation", None)),
    OperationBody::ManageData(op) => ("manage_data", to_raw_value(op)?),
    OperationBody::BumpSequence(op) => ("bump_sequence", to_raw_value(op)?),
    OperationBody::CreateClaimableBalance(op) => ("create_claimable_balance", to_raw_value(op)?),
    OperationBody::ClaimClaimableBalance(op) => ("claim_claimable_balance", to_raw_value(op)?),
    OperationBody::BeginSponsoringFutureReserves(op) => {
      ("begin_sponsoring_future_reserves", to_raw_value(op)?)
    }
    OperationBody::EndSponsoringFutureReserves => {
      return Ok(("end_sponsoring_future_reserves", None));
    }
    OperationBody::RevokeSponsorship(op) => ("revoke_sponsorship", to_raw_value(op)?),
    OperationBody::Clawback(op) => ("clawback", to_raw_value(op)?),
    OperationBody::ClawbackClaimableBalance(op) => {
      ("clawback_claimable_balance", to_raw_value(op)?)
    }
    OperationBody::SetTrustLineFlags(op) => ("set_trust_line_flags", to_raw_value(op)?),
    OperationBody::LiquidityPoolDeposit(op) => ("liquidity_pool_deposit", to_raw_value(op)?),
    OperationBody::LiquidityPoolWithdraw(op) => ("liquidity_pool_withdraw", to_raw_value(op)?),
    OperationBody::InvokeHostFunction(op) => {
      return Ok(("invoke_host_function", host_function(&op.host_function)?));
    }
    OperationBody::ExtendFootprintTtl(op) => ("extend_footprint_ttl", to_raw_value(op)?),
    OperationBody::RestoreFootprint(op) => ("restore_footprint", to_raw_value(op)?),
  };
  Ok((kind, Some(details)))
}

fn host_function(function: &HostFunction) -> Result<Option<Box<RawValue>>> {
  Ok(match function {
    HostFunction::InvokeContract(_) => None,
    HostFunction::CreateContract(_) | HostFunction::CreateContractV2(_) => {
      Some(to_raw_value(function)?)
    }
    // the code itself can be 128 KB long, and its hash names it
    HostFunction::UploadContractWasm(code) => {
      let code = code.as_slice();
      let hash = hex(&Sha256::digest(code));
      let details = json!({"upload_contract_wasm": {"hash": hash, "bytes": code.len()}});
      Some(to_raw_value(&details)?)
    }
  })
}
