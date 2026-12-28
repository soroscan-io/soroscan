use std::io::Read;

use stellar_xdr::{LedgerCloseMeta, LedgerCloseMetaBatch, Limited, Limits, ReadXdr};

use crate::error::{Error, Result, ledger_error};

const PARTITION_SIZE: u32 = 64_000;
// a contract may take a value nested up to depth 500, and in a ledger that
// value sits below several more levels
const XDR_DEPTH: u32 = 1500;

/// Stack for every thread that reads ledgers: values nested as deep as the
/// limit above allows need more than the usual 2 MB.
pub const STACK_BYTES: usize = 8 << 20;

// far above the largest ledger seen, low enough to stop a decompression bomb
const MAX_LEDGER_BYTES: u64 = 512 << 20;

/// Archive path of a ledger. Names start with the complement of the sequence,
/// so a listing returns the newest ledger first.
pub fn object_key(sequence: u32) -> String {
  let start = sequence.saturating_sub(sequence % PARTITION_SIZE);
  let end = start.saturating_add(PARTITION_SIZE - 1);
  format!(
    "{:08X}--{start}-{end}/{:08X}--{sequence}.xdr.zst",
    !start, !sequence
  )
}

/// How deep and how long the values in these bytes may be.
pub fn xdr_limits(raw: &[u8]) -> Limits {
  Limits {
    depth: XDR_DEPTH,
    len: raw.len(),
  }
}

/// Decodes one ledger that arrived without its batch.
pub fn decode_meta(raw: &[u8]) -> Result<LedgerCloseMeta> {
  Ok(LedgerCloseMeta::from_xdr(raw, xdr_limits(raw))?)
}

/// Decodes one archive object, rejecting leftover bytes and any batch that is
/// not exactly the requested ledger.
pub fn decode(sequence: u32, compressed: &[u8]) -> Result<LedgerCloseMeta> {
  let mut raw = Vec::new();
  zstd::stream::read::Decoder::new(compressed)
    .map_err(Error::Zstd)?
    .take(MAX_LEDGER_BYTES)
    .read_to_end(&mut raw)
    .map_err(Error::Zstd)?;
  let limits = xdr_limits(&raw);
  let batch = LedgerCloseMetaBatch::read_xdr_to_end(&mut Limited::new(raw.as_slice(), limits))?;
  if batch.start_sequence != sequence || batch.end_sequence != sequence {
    return Err(ledger_error(
      sequence,
      format!(
        "object holds {}..{}",
        batch.start_sequence, batch.end_sequence
      ),
    ));
  }
  let mut metas = batch.ledger_close_metas.into_vec().into_iter();
  match (metas.next(), metas.next()) {
    (Some(meta), None) => Ok(meta),
    (None, _) | (Some(_), Some(_)) => Err(ledger_error(sequence, "batch must hold one ledger")),
  }
}

#[cfg(test)]
pub fn fixture(sequence: u32) -> LedgerCloseMeta {
  let root = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/");
  let compressed = std::fs::read(format!("{root}{}", object_key(sequence))).unwrap();
  decode(sequence, &compressed).unwrap()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names_objects_as_the_archive_does() {
    for (sequence, key) in [
      (
        65_633_433,
        "FC1705FF--65600000-65663999/FC168366--65633433.xdr.zst",
      ),
      (2, "FFFFFFFF--0-63999/FFFFFFFD--2.xdr.zst"),
      (64_000, "FFFF05FF--64000-127999/FFFF05FF--64000.xdr.zst"),
    ] {
      assert_eq!(object_key(sequence), key);
    }
  }

  #[test]
  fn an_unknown_ledger_version_is_an_error() {
    assert!(decode_meta(&[0, 0, 0, 9]).is_err());
  }
}
