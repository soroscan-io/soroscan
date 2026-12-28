use sha2::{Digest, Sha256};
use stellar_xdr::{
  EnvelopeType, FeeBumpTransactionInnerTx, GeneralizedTransactionSet, LedgerCloseMeta,
  LedgerFootprint, Limited, Limits, Memo, Operation, PublicKeyType, TransactionEnvelope,
  TransactionExt, TransactionPhase, TransactionV1Envelope, TxSetComponent, WriteXdr,
};

use crate::error::Result;
use crate::history::model::Address;
use crate::network::Network;

/// What a transaction says before it runs.
pub struct Envelope<'a> {
  pub hash: [u8; 32],
  pub inner_hash: Option<[u8; 32]>,
  pub fee_payer: Address,
  pub source: Address,
  pub memo: &'a Memo,
  pub operations: &'a [Operation],
  /// The entries that it may touch. Only a transaction for contracts has one.
  pub footprint: Option<&'a LedgerFootprint>,
}

impl<'a> Envelope<'a> {
  pub fn open(network: Network, envelope: &'a TransactionEnvelope) -> Result<Self> {
    match envelope {
      TransactionEnvelope::TxV0(envelope) => {
        let tx = &envelope.tx;
        let source = Address::Account(tx.source_account_ed25519.0);
        // the network signs this form as the newer one, which names the type of the key
        let mut signed = Signed::open(network, EnvelopeType::Tx)?;
        signed.add(&PublicKeyType::PublicKeyTypeEd25519)?;
        signed.add(tx)?;
        Ok(Self {
          hash: signed.hash(),
          inner_hash: None,
          fee_payer: source,
          source,
          memo: &tx.memo,
          operations: &tx.operations,
          footprint: None,
        })
      }
      TransactionEnvelope::Tx(envelope) => Self::open_current(network, envelope),
      TransactionEnvelope::TxFeeBump(envelope) => {
        let FeeBumpTransactionInnerTx::Tx(inner) = &envelope.tx.inner_tx;
        let inner = Self::open_current(network, inner)?;
        let mut signed = Signed::open(network, EnvelopeType::TxFeeBump)?;
        signed.add(&envelope.tx)?;
        Ok(Self {
          hash: signed.hash(),
          inner_hash: Some(inner.hash),
          fee_payer: (&envelope.tx.fee_source).into(),
          ..inner
        })
      }
    }
  }

  fn open_current(network: Network, envelope: &'a TransactionV1Envelope) -> Result<Self> {
    let source = (&envelope.tx.source_account).into();
    let mut signed = Signed::open(network, EnvelopeType::Tx)?;
    signed.add(&envelope.tx)?;
    let footprint = match &envelope.tx.ext {
      TransactionExt::V0 => None,
      TransactionExt::V1(data) => Some(&data.resources.footprint),
    };
    Ok(Self {
      hash: signed.hash(),
      inner_hash: None,
      fee_payer: source,
      source,
      memo: &envelope.tx.memo,
      operations: &envelope.tx.operations,
      footprint,
    })
  }
}

// what the signers of a transaction sign, whose hash is its name
struct Signed(Limited<Sha256>);

impl Signed {
  fn open(network: Network, kind: EnvelopeType) -> Result<Self> {
    let mut signed = Self(Limited::new(
      Sha256::new_with_prefix(network.id()),
      Limits::none(),
    ));
    signed.add(&kind)?;
    Ok(signed)
  }

  fn add(&mut self, part: &impl WriteXdr) -> Result<()> {
    Ok(part.write_xdr(&mut self.0)?)
  }

  fn hash(self) -> [u8; 32] {
    self.0.inner.finalize().into()
  }
}

/// Every envelope of a ledger, in the order of its transaction set.
pub fn envelopes(meta: &LedgerCloseMeta) -> Vec<&TransactionEnvelope> {
  match meta {
    LedgerCloseMeta::V0(meta) => meta.tx_set.txs.iter().collect(),
    LedgerCloseMeta::V1(meta) => of_phases(&meta.tx_set),
    LedgerCloseMeta::V2(meta) => of_phases(&meta.tx_set),
  }
}

fn of_phases(set: &GeneralizedTransactionSet) -> Vec<&TransactionEnvelope> {
  let GeneralizedTransactionSet::V1(set) = set;
  set.phases.iter().flat_map(of_phase).collect()
}

fn of_phase(phase: &TransactionPhase) -> Vec<&TransactionEnvelope> {
  match phase {
    TransactionPhase::V0(components) => components
      .iter()
      .flat_map(|component| {
        let TxSetComponent::TxsetCompTxsMaybeDiscountedFee(component) = component;
        component.txs.iter()
      })
      .collect(),
    TransactionPhase::V1(component) => component
      .execution_stages
      .iter()
      .flat_map(|stage| stage.0.iter())
      .flat_map(|cluster| cluster.0.iter())
      .collect(),
  }
}
