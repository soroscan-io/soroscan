use std::io::{BufWriter, Write};
use std::path::Path;

use foldhash::HashMap;

use crate::error::{Error, Result};
use crate::history::chain::Link;
use crate::history::coverage::{covering, names_of};
use crate::history::csv;
use crate::history::days::DaysReader;
use crate::history::dictionary::Dictionaries;
use crate::history::file::at;
use crate::history::manifest::{Manifest, Segment};
use crate::history::model::{Address, Token};
use crate::history::sums::Total;

const HEADER: &str =
  "ledger,token,minted,burned,clawed_back,fees,accounts,contracts,pools,held,claimable\n";

/// What happened to a token since the first ledger.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct Totals {
  minted: Total,
  burned: Total,
  clawed_back: Total,
  /// Only in XLM. They go to the network, which is no holder.
  fees: Total,
  /// What accounts, contracts and pools have in the end.
  held: [Total; 3],
}

impl Totals {
  fn merge(&mut self, other: &Self) {
    self.minted.merge(other.minted);
    self.burned.merge(other.burned);
    self.clawed_back.merge(other.clawed_back);
    self.fees.merge(other.fees);
    for (own, added) in self.held.iter_mut().zip(other.held) {
      own.merge(added);
    }
  }

  // the coins that the network started with are in no ledger of the archive
  fn add_first_coins(&mut self) {
    let coins = i128::from(Link::GENESIS.total_coins);
    let [accounts, _, _] = &mut self.held;
    accounts.add(coins);
    self.minted.add(coins);
  }

  fn all_held(&self) -> Total {
    let mut all = Total::default();
    self.held.into_iter().for_each(|held| all.merge(held));
    all
  }

  /// What exists and has no holder: it lies in claimable balances.
  fn claimable(&self) -> Total {
    let mut left = self.minted;
    for gone in [self.burned, self.clawed_back, self.fees, self.all_held()] {
      left.merge(gone.negated());
    }
    left
  }
}

/// Prints the totals of these tokens, or of all when none is named.
pub fn print(folder: &Path, tokens: &[&str]) -> Result<()> {
  let mut out = BufWriter::with_capacity(1 << 20, std::io::stdout().lock());
  write(folder, tokens, &mut out)?;
  out.flush().map_err(at(Path::new("standard output")))
}

/// Writes a line for each token, sorted by its name, with what was minted,
/// burned and clawed back up to the last ledger of the index, what the holders
/// have, and what therefore lies in claimable balances: minted less burned,
/// clawed back, fees and held. A sum outside of i128 is written as `overflow`.
pub fn write(folder: &Path, tokens: &[&str], out: &mut impl Write) -> Result<()> {
  let manifest = Manifest::existing(folder)?;
  let last = manifest.segments.last();
  let last = last.map_or(0, |segment| segment.last_ledger);
  let first = Link::GENESIS.sequence.saturating_add(1);
  let mut all: HashMap<Token, Totals> = HashMap::default();
  for sharing in covering(&manifest, first, last)?.chunk_by(|_, _| !manifest.separate) {
    let names = names_of(folder, &manifest, sharing)?;
    let found = Ids::new(&names)?.add_up(folder, sharing)?;
    for (id, totals) in (0..).zip(found) {
      if let Some(totals) = totals {
        let own = all.entry(names.tokens.get(id)?).or_default();
        own.merge(&totals);
      }
    }
  }
  if let Some(totals) = all.get_mut(&Token::Native) {
    totals.add_first_coins();
  }

  let mut lines: Vec<(Vec<u8>, Totals)> = all
    .into_iter()
    .map(|(token, totals)| (token.name(), totals))
    .collect();
  if !tokens.is_empty() {
    lines.retain(|(name, _)| tokens.iter().any(|token| token.as_bytes() == name));
    let missing = |token: &&&str| !lines.iter().any(|(name, _)| token.as_bytes() == name);
    if let Some(token) = tokens.iter().find(missing) {
      return Err(Error::Usage(format!("the index has no sums of {token}")));
    }
  }
  lines.sort_unstable_by(|(one, _), (other, _)| one.cmp(other));
  let mut text = HEADER.as_bytes().to_vec();
  for (name, totals) in &lines {
    add_line(&mut text, last, name, totals);
  }
  let written = out.write_all(&text);
  written.map_err(at(Path::new("standard output")))
}

fn add_line(text: &mut Vec<u8>, ledger: u32, name: &[u8], totals: &Totals) {
  text.extend(format!("{ledger},").as_bytes());
  csv::field(text, name);
  let [accounts, contracts, pools] = totals.held;
  for sum in [
    totals.minted,
    totals.burned,
    totals.clawed_back,
    totals.fees,
    accounts,
    contracts,
    pools,
    totals.all_held(),
    totals.claimable(),
  ] {
    text.extend(format!(",{sum}").as_bytes());
  }
  text.push(b'\n');
}

/// Adds up segments that share their dictionaries, by id.
struct Ids {
  /// Place in `Totals::held` of an address, by its id.
  holders: Vec<u8>,
  tokens: Vec<Option<Totals>>,
}

impl Ids {
  fn new(names: &Dictionaries) -> Result<Self> {
    let length = |bound: u32| usize::try_from(bound).unwrap_or(0);
    let mut holders = vec![u8::MAX; length(names.addresses.bound())];
    names.addresses.for_each(|id, address| {
      let slot = usize::try_from(id).ok().and_then(|id| holders.get_mut(id));
      if let Some(slot) = slot {
        *slot = match address {
          Address::Account(_) => 0,
          Address::Contract(_) => 1,
          Address::Pool(_) => 2,
        };
      }
    })?;
    Ok(Self {
      holders,
      tokens: vec![None; length(names.tokens.bound())],
    })
  }

  fn add_up(mut self, folder: &Path, segments: &[Segment]) -> Result<Vec<Option<Totals>>> {
    for segment in segments {
      let days = DaysReader::open(&segment.folder(folder), segment.first_ledger)?;
      for (key, sums) in days.tokens()? {
        let totals = self.token(key.token)?;
        totals.minted.merge(sums.minted.total);
        totals.burned.merge(sums.burned.total);
        totals.clawed_back.merge(sums.clawed_back.total);
      }
      for block in 0..days.flow_blocks() {
        for (key, flow) in days.flow_block(block)? {
          let holder = usize::try_from(key.address).ok();
          let holder = holder.and_then(|id| self.holders.get(id)).copied();
          let sums = flow.sums();
          let totals = self.token(key.token)?;
          totals.fees.merge(sums.fees.total);
          holder
            .and_then(|holder| totals.held.get_mut(usize::from(holder)))
            .ok_or_else(|| unknown("address", key.address))?
            .merge(sums.change());
        }
      }
    }
    Ok(self.tokens)
  }

  fn token(&mut self, id: u32) -> Result<&mut Totals> {
    let slot = usize::try_from(id)
      .ok()
      .and_then(|id| self.tokens.get_mut(id));
    let slot = slot.ok_or_else(|| unknown("token", id))?;
    Ok(slot.get_or_insert_default())
  }
}

fn unknown(kind: &str, id: u32) -> Error {
  Error::Unexpected(format!(
    "a sum belongs to the {kind} {id}, which has no name"
  ))
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::sample::{ledgers, some_ledgers, store};
  use proptest::prelude::*;
  use std::collections::BTreeMap;

  fn found(folder: &Folder, tokens: &[&str]) -> Result<String> {
    let mut out = Vec::new();
    write(folder.path(), tokens, &mut out)?;
    Ok(String::from_utf8_lossy(&out).into_owned())
  }

  fn from_the_start(mut ledgers: Vec<LedgerFacts>) -> Vec<LedgerFacts> {
    for (sequence, ledger) in (2..).zip(&mut ledgers) {
      ledger.sequence = sequence;
    }
    ledgers
  }

  // upper and lower half of a sum, added up without carrying
  type Halves = [i128; 2];

  fn add(sum: &mut Halves, total: Total, times: i128) {
    sum[0] += times * total.high;
    sum[1] += times * i128::from(total.low);
  }

  fn text([high, low]: Halves) -> String {
    let high = high + low.div_euclid(1 << 64);
    let low = low.rem_euclid(1 << 64);
    let whole = i64::try_from(high).map(|high| i128::from(high) * (1 << 64) + low);
    whole.map_or("overflow".to_owned(), |whole| whole.to_string())
  }

  // the simplest way to add them up: a column after the other, left to right
  fn wanted(ledgers: &[LedgerFacts]) -> BTreeMap<Vec<u8>, String> {
    let mut columns: BTreeMap<Vec<u8>, [Halves; 9]> = BTreeMap::new();
    for ledger in ledgers {
      for (token, sums) in &ledger.sums.tokens {
        let columns = columns.entry(token.name()).or_default();
        for (column, tally, sign) in [
          (0, sums.minted, 1),
          (1, sums.burned, -1),
          (2, sums.clawed_back, -1),
        ] {
          add(&mut columns[column], tally.total, 1);
          add(&mut columns[8], tally.total, sign);
        }
      }
      for ((address, token), flow) in &ledger.flows {
        let columns = columns.entry(token.name()).or_default();
        let holder = match address {
          Address::Account(_) => 4,
          Address::Contract(_) => 5,
          Address::Pool(_) => 6,
        };
        let sums = flow.sums();
        add(&mut columns[3], sums.fees.total, 1);
        add(&mut columns[8], sums.fees.total, -1);
        for (tally, sign) in [(sums.received, 1), (sums.sent, -1), (sums.fees, -1)] {
          add(&mut columns[holder], tally.total, sign);
          add(&mut columns[7], tally.total, sign);
          add(&mut columns[8], tally.total, -sign);
        }
      }
    }
    let last = ledgers[ledgers.len() - 1].sequence;
    let line = |(name, mut columns): (Vec<u8>, [Halves; 9])| {
      if name == b"XLM" {
        for column in [0, 4, 7] {
          columns[column][1] += 1_000_000_000_000_000_000;
        }
      }
      let mut line = format!("{last},").into_bytes();
      csv::field(&mut line, &name);
      let sums = columns.map(text).join(",");
      let line = format!("{},{sums}\n", String::from_utf8_lossy(&line));
      (name, line)
    };
    columns.into_iter().map(line).collect()
  }

  #[test]
  fn every_token_adds_up_over_all_segments() {
    let ledgers = from_the_start(some_ledgers());
    let (first, second) = ledgers.split_at(ledgers.len() / 2);
    let wanted = wanted(&ledgers);
    let lines: String = wanted.values().map(String::as_str).collect();
    assert!(lines.contains("overflow"), "{lines}");
    for separate in [false, true] {
      let folder = Folder::create();
      store(folder.path(), &[first, second], separate);
      assert_eq!(found(&folder, &[]).unwrap(), format!("{HEADER}{lines}"));
      let xlm = wanted.get(b"XLM".as_slice()).unwrap();
      assert_eq!(found(&folder, &["XLM"]).unwrap(), format!("{HEADER}{xlm}"));
    }
  }

  #[test]
  fn a_token_that_the_index_does_not_know_is_an_error() {
    let ledgers = from_the_start(some_ledgers());
    let folder = Folder::create();
    store(folder.path(), &[&ledgers], false);
    let error = found(&folder, &["XLM", "XML"]).unwrap_err().to_string();
    assert_eq!(error, "the index has no sums of XML");
  }

  #[test]
  fn an_index_without_its_start_or_with_a_gap_is_refused() {
    let ledgers = some_ledgers();
    let late = Folder::create();
    store(late.path(), &[&ledgers], false);
    let error = found(&late, &[]).unwrap_err().to_string();
    assert!(error.contains("the index has no ledger 2,"), "{error}");

    let ledgers = from_the_start(ledgers);
    let gap = Folder::create();
    store(gap.path(), &[&ledgers[..1], &ledgers[2..]], false);
    let error = found(&gap, &[]).unwrap_err().to_string();
    assert!(error.contains("the index has no ledger 3,"), "{error}");
    assert!(found(&Folder::create(), &[]).is_err());
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(16))]
    #[test]
    fn any_index_gives_what_its_ledgers_say(
      ledgers in ledgers(),
      separate in any::<bool>(),
    ) {
      let ledgers = from_the_start(ledgers);
      let folder = Folder::create();
      let (one, other) = ledgers.split_at(ledgers.len() / 3);
      store(folder.path(), &[one, other], separate);
      let lines: String = wanted(&ledgers).into_values().collect();
      prop_assert_eq!(found(&folder, &[]).unwrap(), format!("{HEADER}{lines}"));
    }
  }
}
