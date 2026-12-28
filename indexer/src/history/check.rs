use std::collections::{BTreeMap, hash_map};
use std::path::Path;

use foldhash::HashMap;

use crate::error::{Error, Result, ledger_error};
use crate::history::arguments::ArgumentReader;
use crate::history::blocks::Part;
use crate::history::chunk::Digests;
use crate::history::days::{DaysReader, PairDay, TokenDay};
use crate::history::dictionary::{Dictionaries, Dictionary, Function, Record};
use crate::history::facts::{Digest, Fact, RowFact, Standing, mark};
use crate::history::figures::{Figures, FiguresReader};
use crate::history::hashes::{HashEntry, HashReader};
use crate::history::lists::ListReader;
use crate::history::lives::LifeReader;
use crate::history::model::{Address, Amount, Token};
use crate::history::rows::{AmountForm, Other, Position, RowReader, ShapeSide, StoredRow};
use crate::history::sums::{NetworkSums, PairSums, Tally, TokenSums};

/// What a segment must say, as the ledgers said it.
pub struct Expected<'a> {
  pub first_ledger: u32,
  pub figures: &'a [Figures],
  pub hashes: &'a [HashEntry],
  /// How many lines about lives. Without any there is no file for them.
  pub lives: u64,
  pub digests: &'a Digests,
}

/// Reads a finished segment from its files and the dictionaries on disk, and
/// fails unless it says exactly what its ledgers said.
pub fn check(folder: &Path, names: &Dictionaries, expected: &Expected<'_>) -> Result<()> {
  let first_ledger = expected.first_ledger;
  let figures = FiguresReader::open(folder, first_ledger)?.all()?;
  if figures != expected.figures {
    return Err(differs(folder, "ledgers"));
  }
  check_hashes(folder, &figures, expected)?;

  let mut reading = Reading {
    folder,
    first_ledger,
    addresses: Names::new(&names.addresses),
    tokens: Names::new(&names.tokens),
    functions: Names::new(&names.functions),
    digests: Digests {
      ledgers: vec![Digest::default(); figures.len()],
      whole: Digest::default(),
    },
    positions: Vec::new(),
    standing: Standing::default(),
  };
  reading.rows()?;
  for part in [Part::Accounts, Part::Contracts, Part::Tokens] {
    reading.list(part)?;
  }
  if reading.standing != Standing::default() {
    return Err(differs(folder, "accounts, contracts or tokens"));
  }
  reading.calls()?;
  reading.days()?;
  if expected.lives > 0 && reading.lives()? != expected.lives {
    return Err(differs(folder, Part::Lives.name()));
  }
  reading.check_row_counts(&figures)?;

  let ledgers = reading
    .digests
    .ledgers
    .iter()
    .zip(&expected.digests.ledgers);
  for (sequence, (found, said)) in (first_ledger..).zip(ledgers) {
    if found != said {
      return Err(ledger_error(
        sequence,
        "reads back differently from the files",
      ));
    }
  }
  if reading.digests != *expected.digests {
    return Err(differs(folder, "days"));
  }
  Ok(())
}

fn differs(folder: &Path, part: &str) -> Error {
  Error::Damaged {
    path: folder.join(part),
    reason: "does not say what went in".to_owned(),
  }
}

fn check_hashes(folder: &Path, figures: &[Figures], expected: &Expected<'_>) -> Result<()> {
  let reader = HashReader::open(folder, expected.first_ledger)?;
  let of_ledger = |ledger: &Figures| {
    u64::from(ledger.successful)
      .saturating_add(ledger.failed.into())
      .saturating_add(ledger.fee_bumps.into())
  };
  let in_ledgers = figures.iter().map(of_ledger).fold(0, u64::saturating_add);
  let went_in = u64::try_from(expected.hashes.len()).unwrap_or(u64::MAX);
  if reader.hashes() != went_in || in_ledgers != went_in {
    let reason = format!(
      "holds {} hashes, but {went_in} went in and the ledgers have {in_ledgers}",
      reader.hashes()
    );
    let path = folder.join(Part::Hashes.name());
    return Err(Error::Damaged { path, reason });
  }
  let mut finder = reader.finder();
  for entry in expected.hashes {
    if !finder.finds(*entry)? {
      return Err(differs(folder, Part::Hashes.name()));
    }
  }
  Ok(())
}

/// Names as the dictionary on disk has them, with their marks.
struct Names<'a, T: Record> {
  dictionary: &'a Dictionary<T>,
  known: HashMap<u32, (T, u64)>,
}

impl<'a, T: Record> Names<'a, T> {
  fn new(dictionary: &'a Dictionary<T>) -> Self {
    Self {
      dictionary,
      known: HashMap::default(),
    }
  }

  fn get(&mut self, id: u32) -> Result<&(T, u64)> {
    let entry = match self.known.entry(id) {
      hash_map::Entry::Occupied(entry) => entry.into_mut(),
      hash_map::Entry::Vacant(entry) => {
        let name = self.dictionary.get(id)?;
        let mark = mark(&name);
        entry.insert((name, mark))
      }
    };
    Ok(entry)
  }

  fn mark(&mut self, id: u32) -> Result<u64> {
    self.get(id).map(|(_, mark)| *mark)
  }
}

struct Reading<'a> {
  folder: &'a Path,
  first_ledger: u32,
  addresses: Names<'a, Address>,
  tokens: Names<'a, Token>,
  functions: Names<'a, Function>,
  digests: Digests,
  /// Of every row.
  positions: Vec<Position>,
  standing: Standing,
}

impl Reading<'_> {
  fn add(&mut self, position: Position, fact: &Fact<'_>) -> Result<()> {
    let ledger = position.ledger.checked_sub(self.first_ledger);
    let ledger = ledger.and_then(|offset| usize::try_from(offset).ok());
    let digest = ledger.and_then(|offset| self.digests.ledgers.get_mut(offset));
    digest
      .ok_or_else(|| ledger_error(position.ledger, "is not in the segment but has a row"))?
      .add(fact);
    Ok(())
  }

  fn rows(&mut self) -> Result<()> {
    let reader = RowReader::open(self.folder, self.first_ledger)?;
    self.positions.reserve_exact(reader.rows());
    for block in 0..reader.blocks() {
      let rows = reader.block(block)?;
      for row in &rows {
        self.positions.push(row.position);
        self.row(row)?;
      }
      self.standing.add_rows(block, &rows);
    }
    Ok(())
  }

  fn row(&mut self, row: &StoredRow) -> Result<()> {
    let position = row.position;
    let shape = &row.shape;
    let other = match shape.other {
      Other::Nobody => None,
      Other::Source => Some(row.source),
      Other::Separate => row.other,
      Other::Contract(id) | Other::Pool(id) => Some(id),
    };
    let function = shape
      .function
      .map(|id| self.functions.mark(id))
      .transpose()?;
    let fact = Fact::Row(RowFact {
      position,
      always: shape.always,
      succeeded: shape.succeeded,
      kind: shape.kind,
      operations: shape.operations,
      source: self.addresses.mark(row.source)?,
      other: other.map(|id| self.addresses.mark(id)).transpose()?,
      sent: self.side(shape.sent, row.sent)?,
      received: self.side(shape.received, row.received)?,
      function,
    });
    self.add(position, &fact)?;

    for account in row.accounts().into_iter().flatten() {
      let account = self.addresses.mark(account)?;
      self.add(position, &Fact::Account { position, account })?;
    }
    for token in row.tokens().into_iter().flatten() {
      let token = self.tokens.mark(token)?;
      self.add(position, &Fact::Token { position, token })?;
    }
    if let (Some(contract), Some(function)) = (row.called(), function) {
      let contract = self.addresses.mark(contract)?;
      let direct = true;
      let fact = Fact::Contract {
        position,
        contract,
        function,
        direct,
      };
      self.add(position, &fact)?;
    }
    Ok(())
  }

  fn side(&mut self, side: Option<ShapeSide>, known: i128) -> Result<Option<(u64, Amount)>> {
    let Some(side) = side else {
      return Ok(None);
    };
    let amount = match side.amount {
      AmountForm::Known => Amount::Known(known),
      AmountForm::Unknown => Amount::Unknown,
      AmountForm::TooLarge => Amount::TooLarge,
    };
    Ok(Some((self.tokens.mark(side.token)?, amount)))
  }

  fn list(&mut self, part: Part) -> Result<()> {
    let reader = ListReader::open(self.folder, part, self.first_ledger)?;
    for block in 0..reader.blocks() {
      for group in reader.groups(block)? {
        for named in &group.blocks {
          self.standing.remove(part, group.id, *named);
        }
        if group.left_out > 0 {
          self.digests.whole.add(&Fact::LeftOut {
            account: self.addresses.mark(group.id)?,
            transactions: group.left_out,
          });
        }
        for single in &group.singles {
          self.single(part, group.id, single.row, single.note)?;
        }
      }
    }
    Ok(())
  }

  fn single(&mut self, part: Part, id: u32, row: u32, note: u32) -> Result<()> {
    let position = self.position(row)?;
    let fact = match part {
      Part::Accounts => Fact::Account {
        position,
        account: self.addresses.mark(id)?,
      },
      Part::Contracts => Fact::Contract {
        position,
        contract: self.addresses.mark(id)?,
        function: self.functions.mark(note >> 1)?,
        direct: note & 1 == 1,
      },
      Part::Tokens
      | Part::Hashes
      | Part::Rows
      | Part::Arguments
      | Part::Ledgers
      | Part::Days
      | Part::Lives => {
        return Err(differs(self.folder, part.name()));
      }
    };
    self.add(position, &fact)
  }

  fn position(&self, row: u32) -> Result<Position> {
    let place = usize::try_from(row).ok();
    let position = place.and_then(|place| self.positions.get(place));
    position
      .copied()
      .ok_or_else(|| Error::Unexpected(format!("there is no row {row}")))
  }

  fn calls(&mut self) -> Result<()> {
    let reader = ArgumentReader::open(self.folder, self.first_ledger)?;
    for block in 0..reader.blocks() {
      for (key, call) in reader.calls(block)? {
        let position = self.position(key.row)?;
        let xdr = call.xdr(|id| self.addresses.get(id).map(|(address, _)| *address))?;
        let fact = Fact::Call {
          position,
          contract: self.addresses.mark(key.contract)?,
          hash: call.hash,
          fee: call.fee,
          arguments: &xdr,
        };
        self.add(position, &fact)?;
      }
    }
    Ok(())
  }

  // also counts the lines
  fn lives(&mut self) -> Result<u64> {
    let reader = LifeReader::open(self.folder, self.first_ledger)?;
    let mut lines = 0u64;
    for lives in reader.stream() {
      let lives = lives?;
      let called = lives.called.as_ref();
      for event in &lives.events {
        let fact = Fact::Life {
          position: lives.position,
          hash: lives.hash,
          source: lives.source,
          called: called.map(|(contract, function)| (*contract, function.as_slice())),
          event,
        };
        self.add(lives.position, &fact)?;
        lines = lines.saturating_add(1);
      }
    }
    Ok(lines)
  }

  fn days(&mut self) -> Result<()> {
    let reader = DaysReader::open(self.folder, self.first_ledger)?;
    let network = reader.network()?;
    for (day, sums) in &network {
      self.digests.whole.add(&Fact::NetworkDay(*day, sums));
    }
    let tokens = reader.tokens()?;
    for (key, sums) in &tokens {
      self.digests.whole.add(&Fact::TokenDay {
        token: self.tokens.mark(key.token)?,
        day: key.day,
        sums,
      });
    }
    let fees = self.flows(&reader)?;
    let pairs = reader.pairs()?;
    for (key, pair) in &pairs {
      let marks = [self.tokens.mark(key.token)?, self.tokens.mark(key.against)?];
      self.digests.whole.add_pair(key.day, marks, pair);
    }
    if !trades_add_up(&tokens, &pairs) {
      return Err(self.sums_differ("pairs that do not add up to the trades of their tokens"));
    }
    if !fees_add_up(&network, fees) {
      return Err(self.sums_differ("flows that do not add up to the fees of the network"));
    }
    Ok(())
  }

  // also adds up the fees of each day
  fn flows(&mut self, reader: &DaysReader) -> Result<BTreeMap<u32, Tally>> {
    let mut fees: BTreeMap<u32, Tally> = BTreeMap::new();
    for block in 0..reader.flow_blocks() {
      for (key, flow) in reader.flow_block(block)? {
        self.digests.whole.add(&Fact::FlowDay {
          address: self.addresses.mark(key.address)?,
          token: self.tokens.mark(key.token)?,
          day: key.day,
          flow: &flow,
        });
        fees.entry(key.day).or_default().merge(flow.sums().fees);
      }
    }
    Ok(fees)
  }

  fn sums_differ(&self, what: &str) -> Error {
    Error::Damaged {
      path: self.folder.join(Part::Days.name()),
      reason: format!("has {what}"),
    }
  }

  fn check_row_counts(&self, figures: &[Figures]) -> Result<()> {
    let mut rows = self.positions.iter().peekable();
    for (sequence, ledger) in (self.first_ledger..).zip(figures) {
      let mut count = 0u32;
      while rows.next_if(|row| row.ledger == sequence).is_some() {
        count = count.saturating_add(1);
      }
      if count != ledger.rows {
        let reason = format!("has {count} rows, not {}", ledger.rows);
        return Err(ledger_error(sequence, reason));
      }
    }
    Ok(())
  }
}

// every trade counts for its pair, and for each token of the pair
fn trades_add_up(tokens: &[(TokenDay, TokenSums)], pairs: &[(PairDay, PairSums)]) -> bool {
  let mut trades: BTreeMap<TokenDay, Tally> = BTreeMap::new();
  for (key, pair) in pairs {
    let (count, day) = (pair.trades, key.day);
    for (token, total) in [key.token, key.against].into_iter().zip(pair.amounts) {
      let tally = trades.entry(TokenDay { token, day }).or_default();
      tally.merge(Tally { count, total });
    }
  }
  for (key, token) in tokens {
    if trades.remove(key).unwrap_or_default() != token.trades {
      return false;
    }
  }
  trades.is_empty()
}

// every transaction has one payer
fn fees_add_up(network: &[(u32, NetworkSums)], mut fees: BTreeMap<u32, Tally>) -> bool {
  for (day, sums) in network {
    let [successful, failed] = sums.transactions;
    let wanted = Tally {
      count: successful.saturating_add(failed),
      total: sums.fees,
    };
    if fees.remove(day).unwrap_or_default() != wanted {
      return false;
    }
  }
  fees.is_empty()
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
pub mod tests {
  use super::*;
  use crate::history::chunk::Finished;
  use crate::history::file::tests::Folder;
  use crate::history::flows::{Flow, FlowSums};
  use crate::history::ledger::LedgerFacts;
  use crate::history::lives::StoredLives;
  use crate::history::lives::tests::{self as lives, MISTAKES, cut};
  use crate::history::model::{LifeEvent, Transaction};
  use crate::history::sample::{addresses, chunk_of, some_ledgers, tokens, without_lives};
  use crate::history::segment;
  use crate::history::sums::PairSums;

  struct Written {
    folder: Folder,
    names: Dictionaries,
    content: Finished,
    digests: Digests,
  }

  fn write(ledgers: &[LedgerFacts]) -> Written {
    let folder = Folder::create();
    let mut names = Dictionaries::open(&folder.path().join("names"), [0; 3]).unwrap();
    let (content, digests) = chunk_of(ledgers).finish(&mut names).unwrap();
    names.save().unwrap();
    segment::write(folder.path(), &content).unwrap();
    Written {
      folder,
      names,
      content,
      digests,
    }
  }

  impl Written {
    fn check(&self, names: &Dictionaries) -> Result<()> {
      let expected = Expected {
        first_ledger: self.content.first_ledger,
        figures: &self.content.figures,
        hashes: &self.content.hashes,
        lives: self.content.counts.lives,
        digests: &self.digests,
      };
      check(self.folder.path(), names, &expected)
    }
  }

  // the last transaction for which `change` finds something to do
  fn change_one(ledgers: &mut [LedgerFacts], change: impl Fn(&mut Transaction) -> bool) {
    let ledgers = ledgers.iter_mut().rev();
    let mut transactions = ledgers.flat_map(|ledger| ledger.transactions.iter_mut().rev());
    assert!(transactions.any(change));
  }

  /// Changes something that only this part of a segment tells.
  pub fn change(part: Part, ledgers: &mut [LedgerFacts]) {
    let half = ledgers.len() / 2;
    match part {
      Part::Hashes => change_one(ledgers, |transaction| {
        transaction.hash[0] ^= 1;
        true
      }),
      Part::Rows => change_one(ledgers, |transaction| {
        transaction.row.operations += 1;
        true
      }),
      Part::Accounts => change_one(ledgers, |transaction| {
        let known = &transaction.accounts;
        let other = addresses()
          .into_iter()
          .find(|address| !address.is_pool() && !known.contains(address));
        transaction.accounts.extend(other);
        other.is_some()
      }),
      Part::Contracts => change_one(ledgers, |transaction| {
        let Some(used) = transaction.contracts.get_mut(1) else {
          return false;
        };
        let swap = b"swap".to_vec();
        used.function = if used.function == swap {
          b"".to_vec()
        } else {
          swap
        };
        true
      }),
      Part::Tokens => {
        // a list only says in which block of rows a token stands
        let later = ledgers[half..]
          .iter_mut()
          .flat_map(|ledger| &mut ledger.transactions);
        let sides =
          later.flat_map(|transaction| [&mut transaction.row.sent, &mut transaction.row.received]);
        for side in sides.flatten().filter(|side| side.token == tokens()[0]) {
          side.token = tokens()[1];
        }
      }
      Part::Arguments => change_one(ledgers, |transaction| {
        let first = transaction
          .arguments
          .as_mut()
          .and_then(|xdr| xdr.first_mut());
        first.map(|byte| *byte ^= 1).is_some() && !transaction.contracts.is_empty()
      }),
      Part::Ledgers => ledgers[half].close_time += 1,
      Part::Days => ledgers[half].sums.network.accounts_created += 1,
      Part::Lives => change_one(ledgers, |transaction| {
        let Some(LifeEvent::Extended { until, .. }) = transaction.lives.last_mut() else {
          return false;
        };
        *until ^= 1;
        true
      }),
    }
  }

  #[test]
  fn a_part_that_says_something_else_is_noticed() {
    let ledgers = some_ledgers();
    let right = write(&ledgers);
    right.check(&right.names).unwrap();
    for part in Part::ALL {
      let mut changed = ledgers.clone();
      change(part, &mut changed);
      let wrong = write(&changed);
      wrong.check(&wrong.names).unwrap();

      let path = right.folder.path().join(part.name());
      let bytes = std::fs::read(&path).unwrap();
      let others = std::fs::read(wrong.folder.path().join(part.name())).unwrap();
      assert_ne!(others, bytes, "{}", part.name());
      std::fs::write(&path, others).unwrap();
      let error = right.check(&right.names).expect_err(part.name());
      assert!(!error.to_string().contains("damage"), "{error}");
      std::fs::write(&path, bytes).unwrap();
    }
    right.check(&right.names).unwrap();
  }

  #[test]
  fn a_call_that_says_something_else_is_noticed() {
    let ledgers = some_ledgers();
    let right = write(&ledgers);
    let path = right.folder.path().join("args");
    // the other parts keep only the start of a hash
    let damages: [fn(&mut Transaction); 3] = [
      |call| call.hash[31] ^= 1,
      |call| call.fee ^= 1,
      |call| call.hash = call.inner_hash.unwrap(),
    ];
    for damage in damages {
      let mut changed = ledgers.clone();
      change_one(&mut changed, |transaction| {
        let is_kept = transaction.arguments.is_some() && !transaction.contracts.is_empty();
        let is_changed = is_kept && transaction.inner_hash.is_some();
        if is_changed {
          damage(transaction);
        }
        is_changed
      });
      let wrong = write(&changed);
      wrong.check(&wrong.names).unwrap();
      std::fs::copy(wrong.folder.path().join("args"), &path).unwrap();
      let error = right.check(&right.names).unwrap_err().to_string();
      assert!(error.contains("reads back differently"), "{error}");
    }
  }

  #[test]
  fn a_mistake_about_a_life_is_noticed() {
    let ledgers = some_ledgers();
    let right = write(&ledgers);
    let write_again = |said: &[StoredLives]| {
      lives::write(right.folder.path(), right.content.first_ledger, said);
      right.check(&right.names)
    };
    for (name, mistake) in MISTAKES {
      let mut said = right.content.lives.clone();
      mistake(&mut said);
      assert!(write_again(&said).is_err(), "{name}");
    }
    write_again(&right.content.lives).unwrap();
    cut(&right.folder.path().join("lives"));
    assert!(right.check(&right.names).is_err());
  }

  #[test]
  fn ledgers_without_an_event_have_no_file_for_lives() {
    let mut ledgers = some_ledgers();
    let with_events = write(&ledgers);
    ledgers.iter_mut().for_each(without_lives);
    let without = write(&ledgers);
    without.check(&without.names).unwrap();
    let mut files = with_events.folder.files();
    assert!(files.remove(Path::new("lives")).is_some());
    assert!(files == without.folder.files());
    std::fs::remove_file(with_events.folder.path().join("lives")).unwrap();
    assert!(with_events.check(&with_events.names).is_err());
  }

  fn some_pair(ledgers: &mut [LedgerFacts]) -> (&mut Tally, &mut PairSums) {
    let ledger = ledgers
      .iter_mut()
      .rfind(|ledger| !ledger.sums.pairs.is_empty());
    let sums = &mut ledger.unwrap().sums;
    let ((token, _), pair) = sums.pairs.iter_mut().next().unwrap();
    (&mut sums.tokens.get_mut(token).unwrap().trades, pair)
  }

  #[test]
  fn a_pair_that_does_not_fit_its_tokens_is_noticed() {
    let ledgers = some_ledgers();
    let damages: [fn(&mut PairSums); 3] = [
      |pair| pair.trades += 1,
      |pair| pair.amounts[0].add(1),
      |pair| pair.amounts[1].add(-1),
    ];
    for damage in damages {
      let mut changed = ledgers.clone();
      damage(some_pair(&mut changed).1);
      let wrong = write(&changed);
      let error = wrong.check(&wrong.names).unwrap_err().to_string();
      assert!(error.contains("do not add up"), "{error}");
    }
  }

  #[test]
  fn a_pair_that_changed_together_with_its_token_is_noticed() {
    let mut ledgers = some_ledgers();
    let right = write(&ledgers);
    let (trades, pair) = some_pair(&mut ledgers);
    trades.total.add(1);
    pair.amounts[0].add(1);
    let wrong = write(&ledgers);
    wrong.check(&wrong.names).unwrap();
    let [from, to] = [&wrong, &right].map(|written| written.folder.path().join("days"));
    std::fs::copy(from, to).unwrap();
    assert!(right.check(&right.names).is_err());
  }

  // the last flow in which an account paid a fee
  fn some_payer(ledgers: &mut [LedgerFacts]) -> &mut Flow {
    let flows = ledgers.iter_mut().flat_map(|ledger| &mut ledger.flows);
    let mut flows = flows.map(|(_, flow)| flow);
    flows.rfind(|flow| flow.sums().fees.count > 0).unwrap()
  }

  #[test]
  fn fees_of_accounts_that_do_not_fit_the_network_are_noticed() {
    let ledgers = some_ledgers();
    let damages: [fn(&mut FlowSums); 2] =
      [|sums| sums.fees.count += 1, |sums| sums.fees.total.add(1)];
    for damage in damages {
      let mut changed = ledgers.clone();
      some_payer(&mut changed).update(damage);
      let wrong = write(&changed);
      let error = wrong.check(&wrong.names).unwrap_err().to_string();
      assert!(error.contains("do not add up to the fees"), "{error}");
    }
  }

  #[test]
  fn a_flow_of_an_account_that_changed_is_noticed() {
    let ledgers = some_ledgers();
    let right = write(&ledgers);
    let damages: [fn(&mut FlowSums); 4] = [
      |sums| sums.received.count += 1,
      |sums| sums.received.add(1),
      |sums| sums.sent.count += 1,
      |sums| sums.sent.add(1),
    ];
    for damage in damages {
      let mut changed = ledgers.clone();
      some_payer(&mut changed).update(damage);
      let wrong = write(&changed);
      wrong.check(&wrong.names).unwrap();
      let [from, to] = [&wrong, &right].map(|written| written.folder.path().join("days"));
      std::fs::copy(from, to).unwrap();
      assert!(right.check(&right.names).is_err());
    }
  }

  #[test]
  fn names_of_another_index_are_noticed() {
    let mut ledgers = some_ledgers();
    let right = write(&ledgers);
    ledgers[0].transactions.reverse();
    let other = write(&ledgers);
    assert!(right.check(&other.names).is_err());
  }
}
