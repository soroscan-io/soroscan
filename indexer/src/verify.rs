use sha2::{Digest, Sha256};
use stellar_xdr::{
  LedgerCloseMeta, LedgerHeaderHistoryEntry, Limits, TransactionResultPair, TransactionResultSet,
  WriteXdr,
};

use crate::error::{Result, ledger_error};

/// Proves that a ledger is the one asked for and that its results belong to
/// its header. Returns the ledger hash for the check of the next ledger.
///
/// `previous` is the hash of the ledger before, None only for the first ledger of a run.
pub fn verify(
  sequence: u32,
  meta: &LedgerCloseMeta,
  previous: Option<[u8; 32]>,
) -> Result<[u8; 32]> {
  let entry = header_entry(meta);
  let header = &entry.header;
  if header.ledger_seq != sequence {
    return Err(ledger_error(
      sequence,
      format!("header says ledger {}", header.ledger_seq),
    ));
  }
  if let Some(previous) = previous
    && header.previous_ledger_hash.0 != previous
  {
    return Err(ledger_error(
      sequence,
      "does not follow the ledger before it",
    ));
  }
  if sha256(header)? != entry.hash.0 {
    return Err(ledger_error(sequence, "header does not match its hash"));
  }
  let results = TransactionResultSet {
    results: result_pairs(meta)
      .into_iter()
      .cloned()
      .collect::<Vec<_>>()
      .try_into()?,
  };
  if sha256(&results)? != header.tx_set_result_hash.0 {
    return Err(ledger_error(sequence, "results do not match the header"));
  }
  if transaction_set_hash(meta)? != header.scp_value.tx_set_hash.0 {
    return Err(ledger_error(
      sequence,
      "transactions do not match the header",
    ));
  }
  Ok(entry.hash.0)
}

pub fn header_entry(meta: &LedgerCloseMeta) -> &LedgerHeaderHistoryEntry {
  match meta {
    LedgerCloseMeta::V0(meta) => &meta.ledger_header,
    LedgerCloseMeta::V1(meta) => &meta.ledger_header,
    LedgerCloseMeta::V2(meta) => &meta.ledger_header,
  }
}

pub fn previous_hash(meta: &LedgerCloseMeta) -> [u8; 32] {
  header_entry(meta).header.previous_ledger_hash.0
}

fn result_pairs(meta: &LedgerCloseMeta) -> Vec<&TransactionResultPair> {
  match meta {
    LedgerCloseMeta::V0(meta) => meta.tx_processing.iter().map(|tx| &tx.result).collect(),
    LedgerCloseMeta::V1(meta) => meta.tx_processing.iter().map(|tx| &tx.result).collect(),
    LedgerCloseMeta::V2(meta) => meta.tx_processing.iter().map(|tx| &tx.result).collect(),
  }
}

fn transaction_set_hash(meta: &LedgerCloseMeta) -> Result<[u8; 32]> {
  match meta {
    LedgerCloseMeta::V0(meta) => {
      // the first set format hashes its parts without the XDR array length
      let mut hasher = Sha256::new();
      hasher.update(meta.tx_set.previous_ledger_hash.0);
      for envelope in meta.tx_set.txs.iter() {
        hasher.update(envelope.to_xdr(Limits::none())?);
      }
      Ok(hasher.finalize().into())
    }
    LedgerCloseMeta::V1(meta) => sha256(&meta.tx_set),
    LedgerCloseMeta::V2(meta) => sha256(&meta.tx_set),
  }
}

fn sha256(value: &impl WriteXdr) -> Result<[u8; 32]> {
  Ok(Sha256::digest(value.to_xdr(Limits::none())?).into())
}
