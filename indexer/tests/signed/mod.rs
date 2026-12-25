//! Reads contract calls from what users signed instead of from the events the
//! network reported, to check the extractor with none of its code.

use std::collections::HashMap;

use stellar_xdr::{
  FeeBumpTransactionInnerTx, GeneralizedTransactionSet, HostFunction, LedgerCloseMeta,
  OperationBody, ScAddress, ScVal, TransactionEnvelope, TransactionPhase, TxSetComponent,
};

use soroscan_indexer::error::{Result, ledger_error};

const PUBNET_ID: [u8; 32] = [
  0x7a, 0xc3, 0x39, 0x97, 0x54, 0x4e, 0x31, 0x75, 0xd2, 0x66, 0xbd, 0x02, 0x24, 0x39, 0xb2, 0x2c,
  0xdb, 0x16, 0x50, 0x8c, 0x01, 0x16, 0x3f, 0x26, 0xe5, 0xcb, 0x2a, 0x3e, 0x10, 0x45, 0xa9, 0x79,
];

#[derive(Debug, PartialEq, Eq)]
pub struct SignedCall {
  pub contract: [u8; 32],
  pub function: Vec<u8>,
  pub args: Vec<ScVal>,
}

/// Every transaction of the ledger by hash, with the contract call it signed.
pub fn signed_calls(
  ledger: u32,
  meta: &LedgerCloseMeta,
) -> Result<HashMap<[u8; 32], Option<SignedCall>>> {
  let mut out = HashMap::new();
  for envelope in envelopes(meta) {
    let hash = envelope.hash(PUBNET_ID)?;
    if out.insert(hash, signed_call(ledger, envelope)?).is_some() {
      return Err(ledger_error(ledger, "transaction appears twice"));
    }
  }
  Ok(out)
}

fn envelopes(meta: &LedgerCloseMeta) -> Vec<&TransactionEnvelope> {
  let GeneralizedTransactionSet::V1(set) = match meta {
    LedgerCloseMeta::V0(meta) => return meta.tx_set.txs.iter().collect(),
    LedgerCloseMeta::V1(meta) => &meta.tx_set,
    LedgerCloseMeta::V2(meta) => &meta.tx_set,
  };
  let mut out = Vec::new();
  for phase in set.phases.iter() {
    match phase {
      TransactionPhase::V0(components) => {
        for TxSetComponent::TxsetCompTxsMaybeDiscountedFee(component) in components.iter() {
          out.extend(component.txs.iter());
        }
      }
      TransactionPhase::V1(parallel) => {
        for stage in parallel.execution_stages.iter() {
          for cluster in stage.0.iter() {
            out.extend(cluster.0.iter());
          }
        }
      }
    }
  }
  out
}

fn signed_call(ledger: u32, envelope: &TransactionEnvelope) -> Result<Option<SignedCall>> {
  let operations = match envelope {
    TransactionEnvelope::TxV0(envelope) => &envelope.tx.operations,
    TransactionEnvelope::Tx(envelope) => &envelope.tx.operations,
    TransactionEnvelope::TxFeeBump(envelope) => {
      let FeeBumpTransactionInnerTx::Tx(inner) = &envelope.tx.inner_tx;
      &inner.tx.operations
    }
  };
  for operation in operations.iter() {
    if let OperationBody::InvokeHostFunction(invoke) = &operation.body
      && let HostFunction::InvokeContract(call) = &invoke.host_function
    {
      let ScAddress::Contract(contract) = &call.contract_address else {
        return Err(ledger_error(ledger, "call target is not a contract"));
      };
      return Ok(Some(SignedCall {
        contract: contract.0.0,
        function: call.function_name.0.to_vec(),
        args: call.args.to_vec(),
      }));
    }
  }
  Ok(None)
}
