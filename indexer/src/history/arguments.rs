use std::path::Path;

use zstd::bulk::{Compressor, decompress};

use crate::error::{Error, Result};
use crate::history::blocks::{BlockReader, BlockWriter, Part};
use crate::history::file::Seal;
use crate::history::model::Address;
use crate::history::packed::{Packer, Unpacker};
use crate::history::stream::Items;

const BLOCK_BYTES: usize = 1 << 16;
const LEVEL: i32 = 9;

// no block is larger than this, because no transaction comes near it
const LARGEST_BLOCK: usize = 1 << 26;

// How calls lie in their blocks. It stands in the head of every file that has
// calls, so another layout is refused and never misread. A file without calls
// has an empty head.
const LAYOUT: [u8; 1] = [2];

/// Which call: id of the contract, then number of the row.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct CallKey {
  pub contract: u32,
  pub row: u32,
}

impl CallKey {
  fn number(self) -> u64 {
    (u64::from(self.contract) << 32) | u64::from(self.row)
  }
}

/// What is kept of a call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredCall {
  /// Of the transaction, for a fee bump of the outer one.
  pub hash: [u8; 32],
  /// In stroops, what the transaction paid in the end.
  pub fee: i64,
  /// As `pack` makes them.
  pub arguments: Vec<u8>,
}

impl StoredCall {
  /// The arguments as they stood in the transaction.
  pub fn xdr(&self, mut address: impl FnMut(u32) -> Result<Address>) -> Result<Vec<u8>> {
    let mut xdr = Vec::new();
    let mut packed = Unpacker(&self.arguments);
    loop {
      let part = take_part(&mut packed);
      let (plain, id) =
        part.ok_or_else(|| Error::Unexpected("arguments end too early".to_owned()))?;
      xdr.extend(plain);
      let Some(id) = id else {
        return Ok(xdr);
      };
      if !put_address(&address(id)?, &mut xdr) {
        let reason = format!("id {id} in arguments is a pool");
        return Err(Error::Unexpected(reason));
      }
    }
  }
}

// how an address starts in XDR, together with the type of its value
const ACCOUNT: &[u8] = &[0, 0, 0, 18, 0, 0, 0, 0, 0, 0, 0, 0];
const CONTRACT: &[u8] = &[0, 0, 0, 18, 0, 0, 0, 1];

fn address_at(xdr: &[u8]) -> Option<(Address, &[u8])> {
  if let Some(rest) = xdr.strip_prefix(ACCOUNT) {
    let (id, rest) = rest.split_first_chunk()?;
    return Some((Address::Account(*id), rest));
  }
  let (id, rest) = xdr.strip_prefix(CONTRACT)?.split_first_chunk()?;
  Some((Address::Contract(*id), rest))
}

fn put_address(address: &Address, xdr: &mut Vec<u8>) -> bool {
  let (start, id) = match address {
    Address::Account(id) => (ACCOUNT, id),
    Address::Contract(id) => (CONTRACT, id),
    Address::Pool(_) => return false,
  };
  xdr.extend(start);
  xdr.extend(id);
  true
}

/// Puts ids in place of addresses, which are random bytes that nothing else
/// makes shorter. Bytes that only look like an address are no problem: the id
/// gives them back.
pub fn pack(xdr: &[u8], id_of: impl Fn(&Address) -> Option<u32>) -> Vec<u8> {
  let mut out = Packer::default();
  let mut start = xdr;
  let mut rest = xdr;
  while !rest.is_empty() {
    let known = address_at(rest).and_then(|(address, after)| Some((id_of(&address)?, after)));
    if let Some((id, after)) = known {
      put_plain(&mut out, start, rest, true);
      out.0.extend(id.to_le_bytes());
      start = after;
      rest = after;
    } else {
      rest = rest.get(4..).unwrap_or_default();
    }
  }
  put_plain(&mut out, start, rest, false);
  out.0
}

// the bytes of `from` before `to` starts, and whether an id follows them
fn put_plain(out: &mut Packer, from: &[u8], to: &[u8], id_follows: bool) {
  let length = from.len().saturating_sub(to.len());
  let length = u64::try_from(length).unwrap_or(u64::MAX);
  out.number((length << 1) | u64::from(id_follows));
  out
    .0
    .extend(from.iter().take(from.len().saturating_sub(to.len())));
}

// plain bytes and the id behind them; the last ones have none
fn take_part<'a>(packed: &mut Unpacker<'a>) -> Option<(&'a [u8], Option<u32>)> {
  let length: u64 = packed.number()?;
  let (plain, rest) = packed
    .0
    .split_at_checked(usize::try_from(length >> 1).ok()?)?;
  packed.0 = rest;
  if length & 1 == 0 {
    return Some((plain, None));
  }
  let (id, rest) = rest.split_first_chunk()?;
  packed.0 = rest;
  Some((plain, Some(u32::from_le_bytes(*id))))
}

fn take_arguments<'a>(bytes: &mut Unpacker<'a>) -> Option<&'a [u8]> {
  let whole = bytes.0;
  while take_part(bytes)?.1.is_some() {}
  whole.get(..whole.len().checked_sub(bytes.0.len())?)
}

/// Writes calls in the order of their keys. Hashes are random bytes, so they
/// stand beside the compressed ones.
pub struct ArgumentWriter {
  blocks: BlockWriter,
  compressor: Compressor<'static>,
  // of the block that is not written yet
  hashes: Vec<[u8; 32]>,
  waiting: Packer,
  first: CallKey,
  last: CallKey,
}

impl ArgumentWriter {
  pub fn create(folder: &Path, first_ledger: u32) -> Result<Self> {
    Ok(Self {
      blocks: BlockWriter::create(folder, Part::Arguments, first_ledger)?,
      compressor: Compressor::new(LEVEL).map_err(Error::Zstd)?,
      hashes: Vec::new(),
      waiting: Packer::default(),
      first: CallKey::default(),
      last: CallKey::default(),
    })
  }

  pub fn push(&mut self, key: CallKey, call: &StoredCall) -> Result<()> {
    if self.hashes.is_empty() {
      self.first = key;
      self.last = key;
    }
    let contracts = key.contract.wrapping_sub(self.last.contract);
    let row_before = if contracts == 0 { self.last.row } else { 0 };
    self.waiting.number(contracts);
    self.waiting.number(key.row.wrapping_sub(row_before));
    self.waiting.signed(call.fee.into());
    self.waiting.0.extend(&call.arguments);
    self.hashes.push(call.hash);
    self.last = key;
    if self.waiting.0.len() >= BLOCK_BYTES {
      self.write_block()?;
    }
    Ok(())
  }

  fn write_block(&mut self) -> Result<()> {
    let hashes = std::mem::take(&mut self.hashes);
    let waiting = std::mem::take(&mut self.waiting);
    let mut block = Packer::default();
    block.number(u64::try_from(hashes.len()).unwrap_or(u64::MAX));
    block.0.extend(hashes.as_flattened());
    block.number(u64::try_from(waiting.0.len()).unwrap_or(u64::MAX));
    let compressed = self.compressor.compress(&waiting.0);
    block.0.extend(compressed.map_err(Error::Zstd)?);
    self.blocks.push(self.first.number(), &block.0)
  }

  pub fn finish(mut self) -> Result<Seal> {
    if !self.hashes.is_empty() {
      self.write_block()?;
    }
    let head: &[u8] = if self.blocks.is_empty() { &[] } else { &LAYOUT };
    self.blocks.finish(head)
  }
}

#[derive(Debug)]
pub struct ArgumentReader {
  blocks: BlockReader,
}

impl ArgumentReader {
  pub fn open(folder: &Path, first_ledger: u32) -> Result<Self> {
    let blocks = BlockReader::open(folder, Part::Arguments, first_ledger)?;
    if blocks.blocks() > 0 && blocks.head() != LAYOUT {
      return Err(blocks.damaged("holds calls in another layout"));
    }
    Ok(Self { blocks })
  }

  pub fn blocks(&self) -> usize {
    self.blocks.blocks()
  }

  /// All calls in the order of their keys.
  pub fn stream(&self) -> impl Iterator<Item = Result<(CallKey, StoredCall)>> {
    Items::new(self.blocks(), |block| self.calls(block))
  }

  pub fn calls(&self, block: usize) -> Result<Vec<(CallKey, StoredCall)>> {
    let damaged = || self.blocks.damaged("holds calls that cannot be");
    let bytes = self.blocks.read(block)?;
    let mut bytes = Unpacker(&bytes);
    let hashes = take_hashes(&mut bytes).ok_or_else(damaged)?;
    let size = bytes.number().filter(|size| *size <= LARGEST_BLOCK);
    let plain = decompress(bytes.0, size.ok_or_else(damaged)?).map_err(Error::Zstd)?;
    let first = self.blocks.key(block).unwrap_or(0);
    calls_in(&plain, first, hashes).ok_or_else(damaged)
  }

  pub fn finder(&self) -> CallFinder<'_> {
    CallFinder {
      reader: self,
      last: None,
    }
  }
}

fn take_hashes<'a>(bytes: &mut Unpacker<'a>) -> Option<&'a [[u8; 32]]> {
  let count: usize = bytes.number()?;
  let (hashes, rest) = bytes.0.split_at_checked(count.checked_mul(32)?)?;
  bytes.0 = rest;
  Some(hashes.as_chunks().0)
}

fn calls_in(plain: &[u8], first: u64, hashes: &[[u8; 32]]) -> Option<Vec<(CallKey, StoredCall)>> {
  let mut last = CallKey {
    contract: u32::try_from(first >> 32).ok()?,
    row: u32::try_from(first & u64::from(u32::MAX)).ok()?,
  };
  let mut bytes = Unpacker(plain);
  let mut calls = Vec::with_capacity(hashes.len());
  for hash in hashes {
    let contracts: u32 = bytes.number()?;
    let row_before = if contracts == 0 { last.row } else { 0 };
    last = CallKey {
      contract: last.contract.checked_add(contracts)?,
      row: row_before.checked_add(bytes.number()?)?,
    };
    let call = StoredCall {
      hash: *hash,
      fee: i64::try_from(bytes.signed()?).ok()?,
      arguments: take_arguments(&mut bytes)?.to_vec(),
    };
    calls.push((last, call));
  }
  bytes.0.is_empty().then_some(calls)
}

/// Looks up calls. It keeps the block it read last, so asking in the order of
/// the keys reads each block once.
pub struct CallFinder<'a> {
  reader: &'a ArgumentReader,
  last: Option<(usize, Vec<(CallKey, StoredCall)>)>,
}

impl CallFinder<'_> {
  /// None for a call of which nothing was kept.
  pub fn find(&mut self, key: CallKey) -> Result<Option<StoredCall>> {
    let after = key.number().saturating_add(1);
    let after = self.reader.blocks.blocks_below(after);
    let Some(block) = after.checked_sub(1) else {
      return Ok(None);
    };
    let known = self.last.take().filter(|(known, _)| *known == block);
    let calls = match known {
      Some((_, calls)) => calls,
      None => self.reader.calls(block)?,
    };
    let (_, calls) = self.last.insert((block, calls));
    let place = calls.binary_search_by_key(&key, |(key, _)| *key).ok();
    let call = place.and_then(|place| calls.get(place));
    Ok(call.map(|(_, call)| call.clone()))
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;
  use std::collections::BTreeMap;
  use stellar_xdr::{
    AccountId, ContractId, Hash, Limits, PublicKey, ScAddress, ScVal, Uint256, WriteXdr,
  };

  // an id that the test can turn back into its address
  fn id_of(address: &Address) -> Option<u32> {
    let (Address::Account(id) | Address::Contract(id)) = address else {
      return None;
    };
    let odd = matches!(address, Address::Contract(_));
    (id[1..] == [0; 31]).then(|| u32::from(id[0]) * 2 + u32::from(odd))
  }

  fn address_of(id: u32) -> Address {
    let mut bytes = [0; 32];
    bytes[0] = u8::try_from(id / 2).unwrap();
    if id % 2 == 1 {
      Address::Contract(bytes)
    } else {
      Address::Account(bytes)
    }
  }

  fn value() -> impl Strategy<Value = ScVal> {
    let known = any::<u8>().prop_map(|first| {
      let mut id = [0; 32];
      id[0] = first;
      id
    });
    let id = prop_oneof![3 => known, 1 => any::<[u8; 32]>()];
    let address = (any::<bool>(), id).prop_map(|(account, id)| {
      ScVal::Address(if account {
        ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(id))))
      } else {
        ScAddress::Contract(ContractId(Hash(id)))
      })
    });
    prop_oneof![
      address,
      any::<u32>().prop_map(ScVal::U32),
      prop_oneof![Just(18u32), Just(0)].prop_map(ScVal::U32),
    ]
  }

  fn arguments() -> impl Strategy<Value = Vec<u8>> {
    let values = prop::collection::vec(value(), 0..12);
    let xdr = values.prop_map(|values| {
      let parts = values
        .iter()
        .map(|value| value.to_xdr(Limits::none()).unwrap());
      parts.flatten().collect::<Vec<u8>>()
    });
    prop_oneof![4 => xdr, 1 => prop::collection::vec(any::<u8>(), 0..70)]
  }

  prop_compose! {
    // with the arguments as they stood in the transaction
    fn call()(
      hash in any::<[u8; 32]>(),
      fee in prop_oneof![0i64..1_000_000, any::<i64>()],
      xdr in arguments(),
    ) -> (StoredCall, Vec<u8>) {
      (StoredCall { hash, fee, arguments: pack(&xdr, id_of) }, xdr)
    }
  }

  fn key(contract: u32, row: u32) -> CallKey {
    CallKey { contract, row }
  }

  fn write<'a>(
    folder: &Folder,
    calls: impl IntoIterator<Item = (CallKey, &'a StoredCall)>,
  ) -> ArgumentReader {
    let mut writer = ArgumentWriter::create(folder.path(), 64_000).unwrap();
    for (key, call) in calls {
      writer.push(key, call).unwrap();
    }
    writer.finish().unwrap();
    ArgumentReader::open(folder.path(), 64_000).unwrap()
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]
    #[test]
    fn every_call_comes_back_as_it_was(
      calls in prop::collection::btree_map((0u32..40, 0u32..5000), call(), 0..900),
      others in prop::collection::vec((0u32..42, 0u32..5000), 0..90),
    ) {
      let folder = Folder::create();
      let calls = calls.into_iter().map(|((contract, row), call)| (key(contract, row), call));
      let calls = BTreeMap::from_iter(calls);
      let stored = calls.iter().map(|(key, (call, _))| (*key, call));
      let reader = write(&folder, stored.clone());
      let found: Vec<_> = reader.stream().map(Result::unwrap).collect();
      prop_assert_eq!(found, stored.map(|(key, call)| (key, call.clone())).collect::<Vec<_>>());

      let mut finder = reader.finder();
      let others = others.into_iter().map(|(contract, row)| key(contract, row));
      for key in calls.keys().copied().chain(others) {
        let wanted = calls.get(&key);
        let found = finder.find(key).unwrap();
        prop_assert_eq!(found.as_ref(), wanted.map(|(call, _)| call));
        let xdr = found.map(|call| call.xdr(|id| Ok(address_of(id))).unwrap());
        prop_assert_eq!(xdr.as_ref(), wanted.map(|(_, xdr)| xdr));
      }
    }

    #[test]
    fn a_damaged_block_never_panics(
      hashes in 0usize..3,
      plain in prop::collection::vec(prop_oneof![0u8..4, any::<u8>()], 0..60),
    ) {
      if let Some(calls) = calls_in(&plain, 7 << 32, &vec![[1; 32]; hashes]) {
        prop_assert_eq!(calls.len(), hashes);
      }
    }
  }

  #[test]
  fn an_address_is_stored_as_its_id() {
    let mut xdr = Vec::new();
    put_address(&address_of(8), &mut xdr);
    put_address(&address_of(9), &mut xdr);
    assert_eq!(pack(&xdr, id_of), [1, 8, 0, 0, 0, 1, 9, 0, 0, 0, 0]);
  }

  fn call_of(number: u8, arguments: usize) -> StoredCall {
    StoredCall {
      hash: [number; 32],
      fee: i64::from(number) - 100,
      arguments: pack(&vec![number; arguments], |_| None),
    }
  }

  #[test]
  fn many_large_calls_fill_several_blocks() {
    let calls: Vec<StoredCall> = (0..200).map(|number| call_of(number, 5000)).collect();
    let folder = Folder::create();
    let stored: Vec<_> = (0..).map(|row| key(7, row)).zip(&calls).collect();
    let reader = write(&folder, stored.clone());
    assert!(reader.blocks() > 10);
    let mut finder = reader.finder();
    for (key, call) in stored.iter().chain(stored.iter().rev()) {
      assert_eq!(finder.find(*key).unwrap().as_ref(), Some(*call));
    }
  }

  #[test]
  fn a_file_without_calls_has_an_empty_head() {
    let folder = Folder::create();
    let reader = write(&folder, []);
    assert_eq!((reader.blocks(), reader.blocks.head()), (0, [].as_slice()));
    assert_eq!(reader.finder().find(key(0, 0)).unwrap(), None);
  }

  #[test]
  fn a_fee_is_read_exactly_or_refused() {
    let read = |fee: i128| {
      let mut plain = Packer::default();
      plain.0.extend([0, 0]); // the key of the block itself
      plain.signed(fee);
      plain.0.push(0); // no arguments
      calls_in(&plain.0, 7 << 32, &[[1; 32]])
    };
    for fee in [i64::MIN, -1, 0, i64::MAX] {
      assert_eq!(read(fee.into()).unwrap()[0].1.fee, fee);
    }
    for fee in [i128::from(i64::MIN) - 1, i128::from(i64::MAX) + 1] {
      assert_eq!(read(fee), None);
    }
  }

  #[test]
  fn a_block_that_cannot_be_is_an_error() {
    let folder = Folder::create();
    let calls = [call_of(1, 8), call_of(2, 40)];
    let reader = write(&folder, (0..).map(|row| key(7, row)).zip(&calls));
    let whole = reader.blocks.read(0).unwrap();
    let first = reader.blocks.key(0).unwrap();
    let refused = |head: &[u8], block: &[u8]| {
      let mut blocks = BlockWriter::create(folder.path(), Part::Arguments, 64_000).unwrap();
      blocks.push(first, block).unwrap();
      blocks.finish(head).unwrap();
      let reader = ArgumentReader::open(folder.path(), 64_000);
      reader.and_then(|reader| reader.calls(0)).is_err()
    };
    assert!(!refused(&LAYOUT, &whole));
    for head in [[].as_slice(), &[1], &[2, 2]] {
      assert!(refused(head, &whole), "{head:?}");
    }
    let without_one = [&[1], &whole[1..33], &whole[65..]].concat();
    let with_one_more = [&[3], &whole[1..65], &[9; 32], &whole[65..]].concat();
    for block in [
      &without_one,
      &with_one_more,
      &whole[..40],
      &whole[65..],
      &[],
    ] {
      assert!(refused(&LAYOUT, block), "{block:?}");
    }
  }
}
