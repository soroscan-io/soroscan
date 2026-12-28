use jiff::Timestamp;
use stellar_xdr::{
  ContractEventBody, DiagnosticEvent, InnerTransactionResultResult, LedgerCloseMeta,
  OperationResult, OperationResultTr, ScVal, TransactionMeta, TransactionResultPair,
  TransactionResultResult,
};

use crate::error::{Error, Result};
use crate::verify::header_entry;

/// The top-level contract call of one transaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Call {
  pub contract: [u8; 32],
  pub function: Vec<u8>,
  pub args: ScVal,
  pub tx_hash: [u8; 32],
  pub fee_charged: i64,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct LedgerCalls {
  pub close_time: u64,
  pub successful: u32,
  pub failed: u32,
  pub calls: Vec<Call>,
}

impl LedgerCalls {
  pub fn closed_at(&self) -> Result<Timestamp> {
    moment(self.close_time)
  }
}

/// The time that a ledger gives in seconds since 1970.
pub fn moment(close_time: u64) -> Result<Timestamp> {
  i64::try_from(close_time)
    .ok()
    .and_then(|seconds| Timestamp::from_second(seconds).ok())
    .ok_or_else(|| Error::Usage(format!("close time {close_time} is out of range")))
}

pub fn extract(meta: &LedgerCloseMeta) -> Result<LedgerCalls> {
  let header = &header_entry(meta).header;
  let mut out = LedgerCalls {
    close_time: header.scp_value.close_time.0,
    ..LedgerCalls::default()
  };
  for (pair, meta) in transactions(meta) {
    let counter = if is_success(&pair.result.result) {
      &mut out.successful
    } else {
      &mut out.failed
    };
    *counter = counter.saturating_add(1);
    if let Some((contract, function, args)) = diagnostic_events(meta).iter().find_map(function_call)
    {
      out.calls.push(Call {
        contract,
        function,
        args,
        tx_hash: pair.transaction_hash.0,
        fee_charged: pair.result.fee_charged,
      });
    }
  }
  Ok(out)
}

pub(crate) fn transactions(
  meta: &LedgerCloseMeta,
) -> Vec<(&TransactionResultPair, &TransactionMeta)> {
  match meta {
    LedgerCloseMeta::V0(meta) => meta
      .tx_processing
      .iter()
      .map(|tx| (&tx.result, &tx.tx_apply_processing))
      .collect(),
    LedgerCloseMeta::V1(meta) => meta
      .tx_processing
      .iter()
      .map(|tx| (&tx.result, &tx.tx_apply_processing))
      .collect(),
    LedgerCloseMeta::V2(meta) => meta
      .tx_processing
      .iter()
      .map(|tx| (&tx.result, &tx.tx_apply_processing))
      .collect(),
  }
}

/// Reports whether a contract call carries no diagnostic events. A server can
/// run with them turned off, and its ledgers would then look as if no contract
/// had been called.
pub fn omits_diagnostics(meta: &LedgerCloseMeta) -> bool {
  transactions(meta).into_iter().any(|(pair, meta)| {
    has_soroban_meta(meta)
      && diagnostic_events(meta).is_empty()
      && invokes_host_function(&pair.result.result)
  })
}

fn has_soroban_meta(meta: &TransactionMeta) -> bool {
  match meta {
    TransactionMeta::V0(_) | TransactionMeta::V1(_) | TransactionMeta::V2(_) => false,
    TransactionMeta::V3(meta) => meta.soroban_meta.is_some(),
    TransactionMeta::V4(meta) => meta.soroban_meta.is_some(),
  }
}

// extending or restoring storage uses contract resources too, but runs no
// contract, so having no diagnostic events is normal there
fn invokes_host_function(result: &TransactionResultResult) -> bool {
  matches!(
    operation_results(result).first(),
    Some(OperationResult::OpInner(
      OperationResultTr::InvokeHostFunction(_)
    ))
  )
}

pub(crate) fn operation_results(result: &TransactionResultResult) -> &[OperationResult] {
  if let TransactionResultResult::TxSuccess(results) | TransactionResultResult::TxFailed(results) =
    result
  {
    return results;
  }
  if let TransactionResultResult::TxFeeBumpInnerSuccess(inner)
  | TransactionResultResult::TxFeeBumpInnerFailed(inner) = result
    && let InnerTransactionResultResult::TxSuccess(results)
    | InnerTransactionResultResult::TxFailed(results) = &inner.result.result
  {
    return results;
  }
  &[]
}

// versions 0 to 2 end before contracts existed, so they cannot hold a call
fn diagnostic_events(meta: &TransactionMeta) -> &[DiagnosticEvent] {
  match meta {
    TransactionMeta::V0(_) | TransactionMeta::V1(_) | TransactionMeta::V2(_) => &[],
    TransactionMeta::V3(meta) => match &meta.soroban_meta {
      Some(soroban) => &soroban.diagnostic_events,
      None => &[],
    },
    TransactionMeta::V4(meta) => match &meta.soroban_meta {
      Some(_) => &meta.diagnostic_events,
      None => &[],
    },
  }
}

// the first call event is the top-level one; later ones are calls between contracts
fn function_call(event: &DiagnosticEvent) -> Option<([u8; 32], Vec<u8>, ScVal)> {
  let ContractEventBody::V0(body) = &event.event.body;
  let [
    ScVal::Symbol(label),
    ScVal::Bytes(contract),
    ScVal::Symbol(function),
  ] = body.topics.as_slice()
  else {
    return None;
  };
  if label.0.as_slice() != b"fn_call" {
    return None;
  }
  let contract = contract.0.as_slice().try_into().ok()?;
  Some((contract, function.0.to_vec(), body.data.clone()))
}

pub(crate) fn is_success(result: &TransactionResultResult) -> bool {
  match result {
    TransactionResultResult::TxSuccess(_) | TransactionResultResult::TxFeeBumpInnerSuccess(_) => {
      true
    }
    TransactionResultResult::TxFeeBumpInnerFailed(_)
    | TransactionResultResult::TxFailed(_)
    | TransactionResultResult::TxTooEarly
    | TransactionResultResult::TxTooLate
    | TransactionResultResult::TxMissingOperation
    | TransactionResultResult::TxBadSeq
    | TransactionResultResult::TxBadAuth
    | TransactionResultResult::TxInsufficientBalance
    | TransactionResultResult::TxNoAccount
    | TransactionResultResult::TxInsufficientFee
    | TransactionResultResult::TxBadAuthExtra
    | TransactionResultResult::TxInternalError
    | TransactionResultResult::TxNotSupported
    | TransactionResultResult::TxBadSponsorship
    | TransactionResultResult::TxBadMinSeqAgeOrGap
    | TransactionResultResult::TxMalformed
    | TransactionResultResult::TxSorobanInvalid
    | TransactionResultResult::TxFrozenKeyAccessed => false,
  }
}
