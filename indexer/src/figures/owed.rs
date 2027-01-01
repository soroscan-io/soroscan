//! What a vault owes to the traders of the market that uses its money.
//!
//! A trader who is ahead is paid by the vault, one who is behind pays it. The
//! vault does not count that before a bet is closed, but pays a depositor who
//! leaves as if all were closed now. The market works it out from a price that
//! somebody hands in, signed. So it can be known for the last time that this
//! happened, from the entries of the market and that price, and for no other.

use std::collections::HashSet;

use jiff::Timestamp;
use stellar_strkey::Contract;
use stellar_xdr::{
  HostFunction, LedgerCloseMeta, LedgerEntryChange, LedgerEntryData, LedgerKey, OperationBody,
  ScAddress, ScVal, TransactionMeta,
};

use super::archive::read_ledger;
use super::chain::{Servers, instance_key};
use super::model::Owed;
use super::stored::{code_of, data_key, value};
use super::trail::{Before, before};
use super::values::{Reading, amount, bytes, contract, field, number, stored, time, variant};
use crate::error::{Error, Result, ledger_error};
use crate::extract::{is_success, transactions};
use crate::history::envelope::{Envelope, envelopes};
use crate::history::reader::SingleLedgers;
use crate::network::Network;
use crate::verify::header_entry;

/// The code of the markets and price readers for which the sum below gives
/// what the market itself said each time that somebody left its vault.
const MARKET_CODE: [u8; 32] = [
  0x2e, 0xff, 0x6a, 0x59, 0x0f, 0x42, 0x53, 0xb1, 0x56, 0xf4, 0x52, 0xad, 0x6a, 0x28, 0xd7, 0xc7,
  0xc9, 0xad, 0x5c, 0xf1, 0x04, 0x63, 0xed, 0xcf, 0x20, 0x74, 0x62, 0x5c, 0x96, 0x86, 0x40, 0xc5,
];
const PRICE_CODE: [u8; 32] = [
  0xe3, 0x6b, 0x8b, 0xd6, 0x84, 0xc7, 0x8b, 0xe9, 0xc9, 0x1b, 0xfc, 0xb0, 0x22, 0xc9, 0x0e, 0xfc,
  0x19, 0x63, 0x30, 0x23, 0xa1, 0xae, 0x65, 0xc0, 0x0d, 0xb9, 0x3a, 0xc4, 0xb5, 0x23, 0x28, 0xa0,
];

const UNIT: i128 = 1_000_000_000_000_000_000;
/// The only share of the spread that these markets have had.
const HALF: i128 = 500_000_000_000_000_000;
/// Writes without a price, such as a payment, between two with one.
const MOST_WRITES: u32 = 40;
const WORD: usize = 32;

/// The entries that say what a market owes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sources {
  market: [u8; 32],
  vault: [u8; 32],
  /// The market, what is open in it, who reads its prices, who takes a share.
  pub keys: [LedgerKey; 4],
}

/// Both sides of a market, long first.
type Sides = [i128; 2];

#[derive(Debug, Clone, PartialEq, Eq)]
struct Open {
  tokens: Sides,
  notional: Sides,
  index: Sides,
  weight: Sides,
}

/// All but the price.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Terms {
  open: Open,
  /// The part of what borrowers pay that the vault does not get.
  taken: i128,
  feed: Vec<u8>,
  settled_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Price {
  bid: i128,
  ask: i128,
}

/// What one ledger tells about the last price.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Page {
  closed_at: u64,
  price: Option<Price>,
  before: Option<u32>,
}

fn id(address: &str) -> Reading<[u8; 32]> {
  let id = Contract::from_string(address).map_err(|error| error.to_string())?;
  Ok(id.0)
}

impl Sources {
  /// None when the code of the market is not known, or when it uses the money
  /// of another vault.
  pub fn of(
    market: [u8; 32],
    vault: [u8; 32],
    instance: &LedgerEntryData,
  ) -> Reading<Option<Self>> {
    if code_of(Some(instance)) != Some(MARKET_CODE) {
      return Ok(None);
    }
    let instance = value(Some(instance)).ok_or("it has no instance")?;
    let named = |name| id(&contract(stored(instance, name)?)?);
    if named("Vault")? != vault {
      return Ok(None);
    }
    let keys = [
      instance_key(market),
      data_key(market, variant("MarketData")?),
      instance_key(named("Oracle")?),
      instance_key(named("Treasury")?),
    ];
    Ok(Some(Self {
      market,
      vault,
      keys,
    }))
  }

  /// `entries` are in the order of the keys. None when it cannot be known.
  pub fn terms(&self, entries: &[Option<LedgerEntryData>]) -> Reading<Option<Terms>> {
    let [Some(market), Some(data), Some(prices), Some(treasury)] = entries else {
      return Ok(None);
    };
    if Self::of(self.market, self.vault, market)?.as_ref() != Some(self)
      || code_of(Some(prices)) != Some(PRICE_CODE)
    {
      return Ok(None);
    }
    let missing = || "an entry is missing".to_owned();
    let market = value(Some(market)).ok_or_else(missing)?;
    let data = value(Some(data)).ok_or_else(missing)?;
    let prices = value(Some(prices)).ok_or_else(missing)?;
    let treasury = value(Some(treasury)).ok_or_else(missing)?;
    // a market that is closed has a last price of its own
    let is_open = number(stored(market, "Status")?)? == 0;
    let spread = amount(stored(prices, "SpreadReductionFactor")?)?.get();
    if !is_open || spread != HALF {
      return Ok(None);
    }
    let sides = |name| -> Reading<Sides> {
      let both = field(data, name)?;
      let side = |side| Ok::<i128, String>(amount(field(both, side)?)?.get());
      Ok([side("long")?, side("short")?])
    };
    let taken = amount(rate(treasury)?)?.get();
    if taken > UNIT {
      return Err("a share is more than all".to_owned());
    }
    Ok(Some(Terms {
      open: Open {
        tokens: sides("tokens")?,
        notional: sides("notional")?,
        index: sides("borrowing_idx")?,
        weight: sides("borrowing_weight")?,
      },
      taken,
      feed: bytes(stored(market, "FeedId")?)?.to_vec(),
      settled_at: time(field(data, "accrued_at")?)?,
    }))
  }

  /// `since` is the ledger that wrote what is open.
  pub async fn owed(
    &self,
    ledgers: &SingleLedgers,
    terms: &Terms,
    since: u32,
  ) -> Result<Option<Owed>> {
    let mut sequence = since;
    // each write is older than the one before
    for _ in 0..MOST_WRITES {
      let (sources, feed) = (self.clone(), terms.feed.clone());
      let read = move |ledger: &LedgerCloseMeta| sources.page(sequence, ledger, &feed);
      let page = read_ledger(ledgers, sequence, read).await?;
      if page.closed_at == terms.settled_at {
        let owed = page
          .price
          .map(|price| owed(&terms.open, terms.taken, price));
        let owed = owed.transpose();
        let owed = owed.map_err(|reason| ledger_error(sequence, reason))?;
        let Some(amount) = owed else {
          return Ok(None);
        };
        return Ok(Some(Owed {
          amount,
          ledger: sequence,
          at: time_of(page.closed_at)?,
        }));
      }
      match page.before {
        Some(before) if page.closed_at > terms.settled_at && before < sequence => {
          sequence = before;
        }
        _ => break,
      }
    }
    Ok(None)
  }

  fn page(&self, sequence: u32, ledger: &LedgerCloseMeta, feed: &[u8]) -> Result<Page> {
    let [_, data, _, _] = &self.keys;
    let wanted = HashSet::from([data.clone()]);
    let before = match before(sequence, ledger, &wanted)?.remove(data) {
      Some(Before::Held { since, .. }) => Some(since),
      Some(Before::Nothing | Before::Unknown) | None => None,
    };
    Ok(Page {
      closed_at: header_entry(ledger).header.scp_value.close_time.0,
      price: self.last_price(ledger, feed)?,
      before,
    })
  }

  /// The price of the last transaction that handed one to the market. The
  /// market checks the signatures and fails without them, so what counts is
  /// that the transaction succeeded. Another contract in between could be
  /// given a price that it does not pass on, so its calls say nothing.
  fn last_price(&self, ledger: &LedgerCloseMeta, feed: &[u8]) -> Result<Option<Price>> {
    let [_, data, _, _] = &self.keys;
    let mut writers = Vec::new();
    for (pair, meta) in transactions(ledger) {
      if is_success(&pair.result.result) && writes(meta, data) {
        writers.push(pair.transaction_hash.0);
      }
    }
    let mut price = None;
    if writers.is_empty() {
      return Ok(price);
    }
    let mut opened = Vec::new();
    for envelope in envelopes(ledger) {
      let envelope = Envelope::open(Network::Mainnet, envelope)?;
      if writers.contains(&envelope.hash) {
        opened.push(envelope);
      }
    }
    for hash in writers {
      let envelope = opened.iter().find(|envelope| envelope.hash == hash);
      match envelope.map(|envelope| self.handed(envelope, feed)) {
        Some(Handed::Nothing) => {}
        Some(Handed::Price(handed)) => price = Some(handed),
        Some(Handed::Unknown) | None => price = None,
      }
    }
    Ok(price)
  }

  fn handed(&self, envelope: &Envelope<'_>, feed: &[u8]) -> Handed {
    let [operation] = envelope.operations else {
      return Handed::Unknown;
    };
    let OperationBody::InvokeHostFunction(invoke) = &operation.body else {
      return Handed::Unknown;
    };
    let HostFunction::InvokeContract(call) = &invoke.host_function else {
      return Handed::Unknown;
    };
    if !matches!(&call.contract_address, ScAddress::Contract(id) if id.0.0 == self.market) {
      return Handed::Unknown;
    }
    if call.function_name.0.as_slice() == b"claim_credit" {
      return Handed::Nothing;
    }
    let report = call.args.last().and_then(|last| bytes(last).ok());
    report
      .and_then(|report| price_of(report, feed))
      .map_or(Handed::Unknown, Handed::Price)
  }
}

/// What a vault owes to this market now, and the ledger since which its entries say so.
pub async fn owed_now(
  chain: &Servers,
  ledgers: &SingleLedgers,
  market: [u8; 32],
  vault: [u8; 32],
) -> Result<Option<(Owed, u32)>> {
  let instance = chain.entries(&[instance_key(market)]).await?;
  let Some((instance, _)) = instance.first() else {
    return Ok(None);
  };
  let failed = |reason| Error::Unexpected(format!("{}: {reason}", Contract(market)));
  let Some(sources) = Sources::of(market, vault, instance).map_err(failed)? else {
    return Ok(None);
  };
  let found = chain.entries(&sources.keys).await?;
  let at = |key: &LedgerKey| found.iter().find(|(entry, _)| entry.to_key() == *key);
  let entries = sources.keys.each_ref().map(|key| Some(at(key)?.0.clone()));
  let [_, data, _, _] = &sources.keys;
  let (Some(terms), Some((_, since))) = (sources.terms(&entries).map_err(failed)?, at(data)) else {
    return Ok(None);
  };
  let owed = sources.owed(ledgers, &terms, *since).await?;
  Ok(owed.map(|owed| (owed, *since)))
}

fn time_of(second: u64) -> Result<Timestamp> {
  let second = i64::try_from(second).ok();
  let time = second.and_then(|second| Timestamp::from_second(second).ok());
  time.ok_or_else(|| Error::Unexpected("a ledger has no time".to_owned()))
}

enum Handed {
  /// It pays somebody and needs no price.
  Nothing,
  Price(Price),
  Unknown,
}

// this one has a plain name for a key
fn rate(treasury: &ScVal) -> Reading<&ScVal> {
  let ScVal::ContractInstance(instance) = treasury else {
    return Err("it is no instance".to_owned());
  };
  let mut entries = instance.storage.iter().flat_map(|storage| storage.iter());
  let is_rate = |key: &ScVal| matches!(key, ScVal::Symbol(key) if key.0.as_slice() == b"Rate");
  let entry = entries.find(|entry| is_rate(&entry.key));
  Ok(&entry.ok_or("it keeps no rate")?.val)
}

fn writes(meta: &TransactionMeta, key: &LedgerKey) -> bool {
  let TransactionMeta::V4(meta) = meta else {
    return false;
  };
  let mut changes = meta.operations.iter().flat_map(|one| one.changes.iter());
  changes.any(
    |change| matches!(change, LedgerEntryChange::Updated(entry) if entry.data.to_key() == *key),
  )
}

/// Reads a signed report: three words about the signers, the place of the
/// data, and there its length, the feed, five other numbers, the price, and
/// what buyers and sellers offer.
fn price_of(report: &[u8], feed: &[u8]) -> Option<Price> {
  let word = |place: usize| {
    let start = place.checked_mul(WORD)?;
    report.get(start..start.checked_add(WORD)?)
  };
  let start = usize::try_from(whole(word(3)?)?).ok()?;
  if start.checked_rem(WORD)? != 0 {
    return None;
  }
  let start = start.checked_div(WORD)?;
  let at = |place: usize| word(start.checked_add(place)?);
  let length = whole(at(0)?)?;
  if length != 288 || at(1)? != feed {
    return None;
  }
  let (bid, ask) = (whole(at(8)?)?, whole(at(9)?)?);
  (bid > 0 && bid <= ask).then_some(Price { bid, ask })
}

/// A number that is not negative and fits.
fn whole(word: &[u8]) -> Option<i128> {
  let (high, low) = word.split_at_checked(16)?;
  let low = i128::from_be_bytes(low.try_into().ok()?);
  (high.iter().all(|byte| *byte == 0) && low >= 0).then_some(low)
}

/// What all traders together would get if they closed now, each at the worse
/// price for the vault, less what they owe it for the money they use.
fn owed(open: &Open, taken: i128, price: Price) -> Reading<i128> {
  let sum = || -> Option<i128> {
    let middle = price.bid.checked_add(price.ask)?.checked_div(2)?;
    let half = price.ask.checked_sub(price.bid)?.checked_div(2)?;
    let half = half.checked_div(2)?;
    let [long, short] = open.tokens;
    let [long_paid, short_paid] = open.notional;
    let long = up(long.checked_mul(middle.checked_add(half)?)?)?;
    let short = down(short.checked_mul(middle.checked_sub(half)?)?)?;
    let won = long.checked_sub(long_paid)?;
    let won = won.checked_add(short_paid.checked_sub(short)?)?;
    let sides = open.notional.into_iter().zip(open.index);
    let sides = sides.zip(open.weight);
    let mut borrowed = sides
      .map(|((notional, index), weight)| down(notional.checked_mul(index)?.checked_sub(weight)?));
    let borrowed = borrowed.try_fold(0_i128, |sum, side| sum.checked_add(side?))?;
    let kept = down(borrowed.checked_mul(UNIT.checked_sub(taken)?)?)?;
    won.checked_sub(kept)
  };
  sum().ok_or_else(|| "a sum is out of range".to_owned())
}

fn down(product: i128) -> Option<i128> {
  product.checked_div_euclid(UNIT)
}

fn up(product: i128) -> Option<i128> {
  down(product.checked_add(UNIT.checked_sub(1)?)?)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::figures::values::made::{address, instance, int, record};
  use crate::lake::{decode, fixture};
  use serde::Deserialize;
  use serde_json::Value;
  use stellar_xdr::{
    ContractDataDurability, ContractDataEntry, ContractExecutable, ContractId, ExtensionPoint,
    Hash, ScBytes,
  };

  const SEQUENCE: u32 = 65_874_192;
  const MARKET: &str = "CCFAGINF6GMNNPIHXDIUM6KOSDMTKIU5J67O5Y75MGOJAYVOVHYUP5ZB";
  const SHARE: i128 = 300_000_000_000_000_000;

  /// The market when somebody left its vault, and the sum that it told then.
  #[derive(Deserialize)]
  struct Leaving {
    ledger: u32,
    said: String,
    bid: String,
    ask: String,
    tokens: [String; 2],
    notional: [String; 2],
    index: [String; 2],
    weight: [String; 2],
  }

  fn leaving() -> Vec<(u32, i128, Open, Price)> {
    let all = include_str!("../../tests/figures/leaving.json");
    let all: Vec<Leaving> = serde_json::from_str(all).unwrap();
    let number = |text: &String| text.parse::<i128>().unwrap();
    let sides = |sides: &[String; 2]| sides.each_ref().map(number);
    let read = |one: &Leaving| {
      let open = Open {
        tokens: sides(&one.tokens),
        notional: sides(&one.notional),
        index: sides(&one.index),
        weight: sides(&one.weight),
      };
      let (bid, ask) = (number(&one.bid), number(&one.ask));
      (one.ledger, number(&one.said), open, Price { bid, ask })
    };
    all.iter().map(read).collect()
  }

  fn ledger() -> LedgerCloseMeta {
    let compressed = include_bytes!("../../tests/figures/65874192.xdr.zst");
    decode(SEQUENCE, compressed).unwrap()
  }

  fn sources() -> Sources {
    let market = id(MARKET).unwrap();
    let key = data_key(market, variant("MarketData").unwrap());
    let other = instance_key([1; 32]);
    let keys = [instance_key(market), key, other.clone(), other];
    Sources {
      market,
      vault: [5; 32],
      keys,
    }
  }

  fn feed() -> Vec<u8> {
    let start = [
      0x00, 0x03, 0x58, 0xcb, 0x12, 0xb1, 0xf5, 0xbb, 0xec, 0xa8, 0xb5, 0xb4,
    ];
    let rest = [
      0x66, 0x60, 0x25, 0xa4, 0x0b, 0x15, 0x52, 0x0a, 0xf1, 0xf8, 0x25, 0x16, 0xee, 0x2f, 0xb9,
      0xa3, 0x35, 0x05, 0x5e, 0x9a,
    ];
    [start.as_slice(), &rest].concat()
  }

  #[test]
  fn the_sum_is_the_one_that_the_market_told_whenever_somebody_left() {
    let all = leaving();
    assert_eq!(all.len(), 6);
    for (ledger, said, open, price) in all {
      assert_eq!(owed(&open, SHARE, price), Ok(said), "{ledger}");
      let other = Price {
        bid: price.bid + 1_000_000_000_000,
        ..price
      };
      assert_ne!(owed(&open, SHARE, other), Ok(said), "{ledger}");
      assert_ne!(owed(&open, 0, price), Ok(said), "{ledger}");
    }
  }

  fn instance_of(code: [u8; 32], entries: &[(&str, ScVal)]) -> Option<LedgerEntryData> {
    let entries = entries.iter();
    let entries = entries.map(|(name, value)| (variant(name).unwrap(), value.clone()));
    let mut value = instance(&entries.collect::<Vec<_>>());
    if let ScVal::ContractInstance(instance) = &mut value {
      instance.executable = ContractExecutable::Wasm(Hash(code));
    }
    data(value)
  }

  fn data(value: ScVal) -> Option<LedgerEntryData> {
    Some(LedgerEntryData::ContractData(ContractDataEntry {
      ext: ExtensionPoint::V0,
      contract: ScAddress::Contract(ContractId(Hash([1; 32]))),
      key: ScVal::Void,
      durability: ContractDataDurability::Persistent,
      val: value,
    }))
  }

  /// A market that is open, with a change.
  fn entries(change: impl FnOnce(&mut Vec<(&'static str, ScVal)>)) -> Vec<Option<LedgerEntryData>> {
    let sides = record(&[("long", int(1)), ("short", int(2))]);
    let names = ["tokens", "notional", "borrowing_idx", "borrowing_weight"];
    let mut open: Vec<(&str, ScVal)> = names.map(|name| (name, sides.clone())).to_vec();
    open.push(("accrued_at", ScVal::U64(7)));
    let mut market = vec![
      ("Vault", address(5)),
      ("Oracle", address(6)),
      ("Treasury", address(7)),
      ("Status", ScVal::U32(0)),
      ("FeedId", ScVal::Bytes(ScBytes(feed().try_into().unwrap()))),
      ("SpreadReductionFactor", int(HALF)),
    ];
    change(&mut market);
    let spread = market.pop().unwrap();
    let rate = (ScVal::Symbol("Rate".try_into().unwrap()), int(SHARE));
    vec![
      instance_of(MARKET_CODE, &market),
      data(record(&open)),
      instance_of(PRICE_CODE, &[spread]),
      data(instance(&[rate])),
    ]
  }

  #[test]
  fn only_a_market_that_is_known_and_open_has_a_sum() {
    let known = entries(|_| {});
    let market = known[0].as_ref().unwrap();
    let sources = Sources::of([1; 32], [5; 32], market).unwrap().unwrap();
    assert_eq!(sources.keys[2], instance_key([6; 32]));
    let terms = sources.terms(&known).unwrap().unwrap();
    assert_eq!((terms.taken, terms.settled_at), (SHARE, 7));
    assert_eq!(terms.open.notional, [1, 2]);

    // the market of another vault, and other code
    assert_eq!(Sources::of([1; 32], [4; 32], market), Ok(None));
    let other = instance_of([9; 32], &[]).unwrap();
    assert_eq!(Sources::of([1; 32], [5; 32], &other), Ok(None));
    let closed = entries(|market| market[3].1 = ScVal::U32(4));
    let spread = entries(|market| market[5].1 = int(HALF - 1));
    let moved = entries(|market| market[1].1 = address(8));
    let mut without = entries(|_| {});
    without[3] = None;
    let mut prices = entries(|_| {});
    prices[2] = instance_of([9; 32], &[("SpreadReductionFactor", int(HALF))]);
    for entries in [closed, spread, moved, without, prices] {
      assert_eq!(sources.terms(&entries), Ok(None));
    }
    let mut damaged = entries(|_| {});
    damaged[1] = data(int(1));
    assert!(sources.terms(&damaged).is_err());
  }

  #[test]
  fn a_sum_that_does_not_fit_is_an_error() {
    let (_, _, mut open, price) = leaving().remove(0);
    open.tokens = [i128::MAX, 0];
    assert!(owed(&open, SHARE, price).is_err());
  }

  #[test]
  fn a_ledger_tells_the_price_that_the_market_was_given() {
    let mut left = leaving().into_iter();
    let (_, _, _, price) = left.find(|(ledger, ..)| *ledger == SEQUENCE).unwrap();
    let page = sources().page(SEQUENCE, &ledger(), &feed()).unwrap();
    assert_eq!(page.price, Some(price));
    assert_eq!(page.closed_at, 1_796_658_895);
    assert!(page.before.is_some_and(|before| before < SEQUENCE));

    // a price of something else, and a ledger without the market
    let other = sources().page(SEQUENCE, &ledger(), &[0; 32]).unwrap();
    assert_eq!(other.price, None);
    let nothing = sources().page(65_633_433, &fixture(65_633_433), &feed());
    let nothing = nothing.unwrap();
    assert_eq!((nothing.price, nothing.before), (None, None));
  }

  fn report(change: impl FnOnce(&mut Vec<u8>)) -> Vec<u8> {
    let mut words = vec![[0_u8; WORD]; 17];
    words[3][31] = 224;
    words[7][30] = 1;
    words[7][31] = 32;
    words[8].copy_from_slice(&feed());
    words[15][31] = 7;
    words[16][31] = 9;
    let mut report = words.concat();
    change(&mut report);
    report
  }

  #[test]
  fn a_report_of_another_shape_has_no_price() {
    let price = |change: fn(&mut Vec<u8>)| price_of(&report(change), &feed());
    assert_eq!(price(|_| {}), Some(Price { bid: 7, ask: 9 }));
    // short, too far away, not at a word, another length, not in order, zero, negative
    assert_eq!(price(|report| report.truncate(500)), None);
    assert_eq!(price(|report| report[3 * WORD] = 0xff), None);
    assert_eq!(price(|report| report[3 * WORD + 31] = 225), None);
    assert_eq!(price(|report| report[7 * WORD + 31] = 64), None);
    assert_eq!(price(|report| report[15 * WORD + 31] = 10), None);
    assert_eq!(price(|report| report[15 * WORD + 31] = 0), None);
    assert_eq!(price(|report| report[15 * WORD] = 0xff), None);
    assert_eq!(price_of(&[], &feed()), None);
  }

  #[test]
  fn what_is_not_known_is_left_out() {
    let json = |owed: Option<Owed>| -> Value {
      let vault = crate::figures::model::Vault {
        asset: None,
        total: crate::figures::model::Amount::new(5).unwrap(),
        shares: crate::figures::model::Amount::new(5).unwrap(),
        share_decimals: None,
        strategy: None,
        parts: Vec::new(),
        idle: None,
        owed,
      };
      let value = serde_json::to_value(&vault).unwrap();
      assert_eq!(
        serde_json::from_value::<crate::figures::model::Vault>(value.clone()).unwrap(),
        vault
      );
      value
    };
    assert_eq!(json(None).get("owed_to_traders"), None);
    let owed = Owed {
      amount: -5,
      ledger: 7,
      at: time_of(1_796_658_895).unwrap(),
    };
    let value = json(Some(owed));
    assert_eq!(value["owed_to_traders"], "-5");
    assert_eq!(value["owed_ledger"], 7);
    assert_eq!(value["owed_at"], "2026-12-07T15:54:55Z");
  }
}
