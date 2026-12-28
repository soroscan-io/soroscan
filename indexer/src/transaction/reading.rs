//! What a ledger says about one of its transactions.

use stellar_xdr::{
  ContractEvent, ContractEventType, HostFunction, InvokeContractArgs, LedgerCloseMeta, LedgerKey,
  OperationBody, ScVal, TransactionMeta, TransactionMetaV4, TransactionResultPair,
};

use super::failure::{HostError, Outcome, Outcomes};
use super::operations::{Memo, Operation};
use super::signatures::{Signature, need_code, signatures};
use crate::args::{value_to_json, values_to_json};
use crate::error::{Error, Result, ledger_error};
use crate::extract::{is_success, transactions};
use crate::history::envelope::{Envelope, envelopes};
use crate::history::events::{MovementKind, fee, token_event};
use crate::history::ledger::verify_known;
use crate::history::model::Token;
use crate::network::Network;
use crate::verify::header_entry;

/// An amount of a token that changed hands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transfer {
  pub kind: MovementKind,
  pub token: Token,
  /// The contract that reported it.
  pub contract: [u8; 32],
  pub from: Option<String>,
  pub to: Option<String>,
  pub amount: i128,
  /// Counted from 1.
  pub operation: usize,
}

pub struct Call {
  pub contract: String,
  pub function: String,
  /// A JSON array.
  pub arguments: String,
  /// As JSON; None when it failed or gave nothing back.
  pub result: Option<String>,
}

pub struct Event {
  pub contract: String,
  /// A JSON array.
  pub topics: String,
  /// As JSON.
  pub data: String,
}

/// Everything about a transaction that its ledger holds.
pub struct Reading {
  pub hash: [u8; 32],
  pub inner_hash: Option<[u8; 32]>,
  pub ledger: u32,
  pub close_time: u64,
  pub succeeded: bool,
  pub outcomes: Outcomes,
  /// What ended a contract call that failed.
  pub host_error: Option<HostError>,
  pub source: String,
  pub fee_payer: String,
  pub fee: i64,
  pub memo: Option<Memo>,
  pub operations: Vec<Operation>,
  pub call: Option<Call>,
  pub transfers: Vec<Transfer>,
  pub events: Vec<Event>,
  pub signatures: Vec<Signature>,
  /// Hashes of the code that it was allowed to run.
  pub codes: Vec<[u8; 32]>,
}

impl Reading {
  /// None when the ledger, which has to pass its checks, has no such
  /// transaction. The hash can also be the one inside of a fee bump.
  pub fn find(
    network: Network,
    sequence: u32,
    ledger: &LedgerCloseMeta,
    hash: [u8; 32],
  ) -> Result<Option<Self>> {
    verify_known(sequence, ledger)?;
    for raw in envelopes(ledger) {
      let envelope = Envelope::open(network, raw)?;
      if envelope.hash != hash && envelope.inner_hash != Some(hash) {
        continue;
      }
      let mut all = transactions(ledger).into_iter();
      let own = all.find(|(pair, _)| pair.transaction_hash.0 == envelope.hash);
      let (pair, meta) = own.ok_or_else(|| ledger_error(sequence, "it has no result"))?;
      let TransactionMeta::V4(meta) = meta else {
        let reason = format!("meta {} lacks the events of its operations", meta.name());
        return Err(ledger_error(sequence, reason));
      };
      let close_time = header_entry(ledger).header.scp_value.close_time.0;
      let signatures = signatures(raw, &envelope);
      let reading = Self::new(
        network,
        (sequence, close_time),
        &envelope,
        signatures,
        pair,
        meta,
      );
      let failed = |error| ledger_error(sequence, format!("transaction: {error}"));
      return reading.map(Some).map_err(failed);
    }
    Ok(None)
  }

  fn new(
    network: Network,
    (ledger, close_time): (u32, u64),
    envelope: &Envelope<'_>,
    signatures: Vec<Signature>,
    pair: &TransactionResultPair,
    meta: &TransactionMetaV4,
  ) -> Result<Self> {
    let succeeded = is_success(&pair.result.result);
    let outcomes = Outcomes::read(&pair.result.result)?;
    let ran = outcomes.operations.len();
    if ran != envelope.operations.len() && (succeeded || ran != 0) {
      let reason = format!("{ran} of {} operations", envelope.operations.len());
      return Err(Error::Unexpected(reason));
    }
    if succeeded && meta.operations.len() != ran {
      let reason = format!("{} records of {ran} operations", meta.operations.len());
      return Err(Error::Unexpected(reason));
    }
    let is_ended = outcomes.operations.iter().any(Outcome::is_ended_by_host);
    let mut transfers = Vec::new();
    let mut events = Vec::new();
    // nothing of a failed transaction took effect
    for (at, operation) in (1..).zip(meta.operations.iter()).filter(|_| succeeded) {
      for event in operation.events.iter() {
        transfers.extend(transfer(network, event, at)?);
        if meta.soroban_meta.is_some() && event.type_ == ContractEventType::Contract {
          events.extend(reported(event)?);
        }
      }
    }
    let returned = meta.soroban_meta.as_ref();
    let returned = returned.and_then(|soroban| soroban.return_value.as_ref());
    let call = envelope.operations.iter().find_map(called);
    let footprint = envelope.footprint;
    let entries = footprint.map(|keys| keys.read_only.iter().chain(keys.read_write.iter()));
    let codes = entries.into_iter().flatten().filter_map(code_of);
    Ok(Self {
      hash: envelope.hash,
      inner_hash: envelope.inner_hash,
      ledger,
      close_time,
      succeeded,
      host_error: match is_ended {
        true => HostError::last(&meta.diagnostic_events)?,
        false => None,
      },
      outcomes,
      source: envelope.source.to_string(),
      fee_payer: envelope.fee_payer.to_string(),
      fee: fee(&meta.events)?,
      memo: Memo::read(envelope.memo),
      operations: envelope
        .operations
        .iter()
        .map(|operation| Operation::read(operation, envelope.source))
        .collect::<Result<_>>()?,
      call: match call {
        Some(call) => Some(Call::read(call, returned.filter(|_| succeeded))?),
        None => None,
      },
      transfers,
      events,
      signatures,
      codes: codes.collect(),
    })
  }

  /// The contracts and the code that have to be known for a complete answer.
  pub fn asks(&self) -> (Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let mut contracts: Vec<[u8; 32]> = self.transfers.iter().filter_map(own_token).collect();
    let raised = self.host_error.as_ref().and_then(HostError::raised);
    contracts.extend(raised.map(|(contract, _)| contract));
    contracts.sort_unstable();
    contracts.dedup();
    let codes = if raised.is_some() || need_code(&self.signatures) {
      self.codes.clone()
    } else {
      Vec::new()
    };
    (contracts, codes)
  }
}

fn own_token(transfer: &Transfer) -> Option<[u8; 32]> {
  match transfer.token {
    Token::Contract(id) => Some(id),
    Token::Native | Token::Credit4 { .. } | Token::Credit12 { .. } => None,
  }
}

impl Call {
  fn read(call: &InvokeContractArgs, returned: Option<&ScVal>) -> Result<Self> {
    let returned = returned.filter(|value| !matches!(value, ScVal::Void));
    Ok(Self {
      contract: call.contract_address.to_string(),
      function: call.function_name.0.to_utf8_string_lossy(),
      arguments: values_to_json(&call.args)?,
      result: returned.map(value_to_json).transpose()?,
    })
  }
}

fn called(operation: &stellar_xdr::Operation) -> Option<&InvokeContractArgs> {
  if let OperationBody::InvokeHostFunction(call) = &operation.body
    && let HostFunction::InvokeContract(call) = &call.host_function
  {
    return Some(call);
  }
  None
}

pub(crate) fn code_of(key: &LedgerKey) -> Option<[u8; 32]> {
  if let LedgerKey::ContractCode(code) = key {
    return Some(code.hash.0);
  }
  None
}

fn transfer(network: Network, event: &ContractEvent, operation: usize) -> Result<Option<Transfer>> {
  let Some(moved) = token_event(network, event)? else {
    return Ok(None);
  };
  let contract = event.contract_id.as_ref().map(|contract| contract.0.0);
  Ok(contract.map(|contract| Transfer {
    kind: moved.kind,
    token: moved.token,
    contract,
    from: moved.from.map(ToString::to_string),
    to: moved.to.map(ToString::to_string),
    amount: moved.amount,
    operation,
  }))
}

fn reported(event: &ContractEvent) -> Result<Option<Event>> {
  let stellar_xdr::ContractEventBody::V0(body) = &event.body;
  let Some(contract) = &event.contract_id else {
    return Ok(None);
  };
  Ok(Some(Event {
    contract: contract.to_string(),
    topics: values_to_json(&body.topics)?,
    data: value_to_json(&body.data)?,
  }))
}
