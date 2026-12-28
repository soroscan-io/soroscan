use std::collections::HashMap;
use std::fmt::Display;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use crate::args::hex;
use crate::error::{Error, Result};
use crate::history::book::Holding;
use crate::history::flows::{Flow, FlowSums};
use crate::history::ledger::LedgerFacts;
use crate::history::model::{Address, Amount, Listing, Side, Token, Transaction};
use crate::history::sums::{NetworkSums, OPERATIONS, PairSums, Sums, Tally, TokenSums};

const DAY_SECONDS: u64 = 86_400;

/// Number of the UTC day since 1970.
pub fn day_of(close_time: u64) -> u32 {
  u32::try_from(close_time / DAY_SECONDS).unwrap_or(u32::MAX)
}

/// The day as `2026-12-01`.
pub fn day_name(day: u32) -> Result<String> {
  let seconds = i64::from(day).saturating_mul(86_400);
  let start = jiff::Timestamp::from_second(seconds)
    .map_err(|error| Error::Unexpected(format!("day {day}: {error}")))?;
  Ok(start.strftime("%Y-%m-%d").to_string())
}

/// One line of JSON that says what the index keeps of a transaction.
pub fn transaction_line(ledger: u32, place: usize, transaction: &Transaction) -> Vec<u8> {
  let listed = transaction.listing == Listing::Always;
  let row = &transaction.row;
  let mut line = Line::default();
  line.raw("{\"ledger\":", ledger);
  line.raw(",\"place\":", place);
  line.text(",\"hash\":", hex(&transaction.hash));
  let inner = transaction.inner_hash.map(|hash| hex(&hash));
  line.optional(",\"inner\":", inner, Line::quoted);
  line.raw(",\"ok\":", row.succeeded);
  line.raw(",\"ops\":", row.operations);
  line.raw(",\"listed\":", listed);
  line.text(",\"kind\":", row.kind.name());
  line.text(",\"source\":", row.source.to_string());
  let other = row.other.map(|other| other.to_string());
  line.optional(",\"other\":", other, Line::quoted);
  line.optional(",\"out\":", row.sent, Line::side);
  line.optional(",\"in\":", row.received, Line::side);
  let function = row.function.as_ref().filter(|_| listed);
  line.optional(",\"function\":", function, Line::quoted);
  let mut accounts: Vec<String> = transaction
    .accounts
    .iter()
    .map(Address::to_string)
    .collect();
  accounts.sort_unstable();
  line.list(",\"accounts\":", &accounts, |line, account| {
    line.quoted(account);
  });
  line.list(",\"contracts\":", &transaction.contracts, |line, used| {
    line.text("[", Address::Contract(used.contract).to_string());
    line.text(",", &used.function);
    line.raw(",", used.direct);
    line.0.push(b']');
  });
  let arguments = transaction.arguments.as_ref().filter(|_| listed);
  line.optional(",\"args\":", arguments, |line, xdr| line.base64(xdr));
  line.end()
}

/// Everything that is counted of the ledgers of one day.
#[derive(Default)]
pub struct Day {
  sums: Sums,
  flows: HashMap<Holding, Flow>,
}

impl Day {
  pub fn add(&mut self, ledger: &LedgerFacts) {
    self.sums.merge(&ledger.sums);
    for (holding, flow) in &ledger.flows {
      self.flows.entry(*holding).or_default().merge(flow);
    }
  }
}

/// The sums of one day: the network, then tokens, flows and pairs by name.
pub fn day_lines(day: &str, Day { sums, flows }: &Day) -> Vec<u8> {
  let mut out = network_line(day, &sums.network);
  let mut tokens: Vec<(Vec<u8>, &TokenSums)> = sums
    .tokens
    .iter()
    .map(|(token, sums)| (token.name(), sums))
    .collect();
  tokens.sort_unstable_by(|(one, _), (other, _)| one.cmp(other));
  for (token, sums) in tokens {
    out.extend(token_line(day, &token, sums));
  }
  let mut flows: Vec<(String, Vec<u8>, &Flow)> = flows
    .iter()
    .map(|((address, token), flow)| (address.to_string(), Token::name(token), flow))
    .collect();
  flows.sort_unstable_by(|one, other| (&one.0, &one.1).cmp(&(&other.0, &other.1)));
  for (address, token, flow) in flows {
    out.extend(flow_line(day, &address, &token, &flow.sums()));
  }
  let mut pairs: Vec<([Vec<u8>; 2], PairSums)> = sums.pairs.iter().map(named_pair).collect();
  pairs.sort_unstable_by(|(one, _), (other, _)| one.cmp(other));
  for (tokens, sums) in pairs {
    out.extend(pair_line(day, &tokens, &sums));
  }
  out
}

// the order of names is not the one that tokens have
fn named_pair((tokens, sums): (&(Token, Token), &PairSums)) -> ([Vec<u8>; 2], PairSums) {
  let mut names = <[Token; 2]>::from(*tokens).map(|token| token.name());
  let mut sums = *sums;
  if !names.is_sorted() {
    names.reverse();
    sums.amounts.reverse();
  }
  (names, sums)
}

fn network_line(day: &str, sums: &NetworkSums) -> Vec<u8> {
  let mut line = Line::default();
  line.text("{\"day\":", day);
  line.text(",\"what\":", "network");
  line.pair(",\"transactions\":", sums.transactions);
  let operations: Vec<(&str, [u64; 2])> = OPERATIONS
    .into_iter()
    .zip(sums.operations)
    .filter(|(_, counts)| *counts != [0, 0])
    .collect();
  line.0.extend(b",\"operations\":{");
  line.items(&operations, |line, (name, counts)| {
    line.quoted(name);
    line.pair(":", *counts);
  });
  line.0.push(b'}');
  line.text(",\"fees\":", sums.fees.to_string());
  line.raw(",\"accounts_created\":", sums.accounts_created);
  line.raw(",\"accounts_removed\":", sums.accounts_removed);
  line.end()
}

fn token_line(day: &str, token: &[u8], sums: &TokenSums) -> Vec<u8> {
  let mut line = Line::default();
  line.text("{\"day\":", day);
  line.text(",\"what\":", "token");
  line.text(",\"token\":", token);
  let names = [
    ",\"transfers\":",
    ",\"minted\":",
    ",\"burned\":",
    ",\"clawed_back\":",
    ",\"trades\":",
  ];
  for (name, tally) in names.into_iter().zip(sums.tallies()) {
    line.tally(name, tally);
  }
  let trust_lines = [sums.trust_lines_added, sums.trust_lines_removed];
  line.pair(",\"trust_lines\":", trust_lines);
  line.end()
}

fn flow_line(day: &str, address: &str, token: &[u8], sums: &FlowSums) -> Vec<u8> {
  let mut line = Line::default();
  line.text("{\"day\":", day);
  line.text(",\"what\":", "flow");
  line.text(",\"address\":", address);
  line.text(",\"token\":", token);
  line.tally(",\"in\":", &sums.received);
  line.tally(",\"out\":", &sums.sent);
  line.tally(",\"fees\":", &sums.fees);
  line.end()
}

fn pair_line(day: &str, tokens: &[Vec<u8>; 2], sums: &PairSums) -> Vec<u8> {
  let mut line = Line::default();
  line.text("{\"day\":", day);
  line.text(",\"what\":", "pair");
  line.list(",\"tokens\":", tokens, |line, token| line.quoted(token));
  line.raw(",\"trades\":[", sums.trades);
  for amount in sums.amounts {
    line.text(",", amount.to_string());
  }
  line.0.push(b']');
  line.end()
}

// writes JSON without spaces, and keeps every byte of text that is not UTF-8
#[derive(Default)]
struct Line(Vec<u8>);

impl Line {
  fn raw(&mut self, name: &str, value: impl Display) {
    self.0.extend(name.as_bytes());
    self.0.extend(value.to_string().as_bytes());
  }

  fn text(&mut self, name: &str, value: impl AsRef<[u8]>) {
    self.0.extend(name.as_bytes());
    self.quoted(value);
  }

  fn quoted(&mut self, value: impl AsRef<[u8]>) {
    self.0.push(b'"');
    for byte in value.as_ref() {
      match byte {
        b'"' | b'\\' => self.0.extend([b'\\', *byte]),
        b' '..=b'~' => self.0.push(*byte),
        _ => self.0.extend(format!("\\u{byte:04x}").as_bytes()),
      }
    }
    self.0.push(b'"');
  }

  fn optional<T>(&mut self, name: &str, value: Option<T>, write: impl Fn(&mut Self, T)) {
    self.0.extend(name.as_bytes());
    match value {
      Some(value) => write(self, value),
      None => self.0.extend(b"null"),
    }
  }

  fn side(&mut self, side: Side) {
    self.text("[", side.token.name());
    let amount = match side.amount {
      Amount::Known(amount) => amount.to_string(),
      Amount::Unknown => String::new(),
      Amount::TooLarge => "overflow".to_owned(),
    };
    self.text(",", amount);
    self.0.push(b']');
  }

  fn items<T>(&mut self, items: &[T], write: impl Fn(&mut Self, &T)) {
    for (position, item) in items.iter().enumerate() {
      if position > 0 {
        self.0.push(b',');
      }
      write(self, item);
    }
  }

  fn list<T>(&mut self, name: &str, items: &[T], write: impl Fn(&mut Self, &T)) {
    self.raw(name, '[');
    self.items(items, write);
    self.0.push(b']');
  }

  fn pair(&mut self, name: &str, [first, second]: [u64; 2]) {
    self.0.extend(name.as_bytes());
    self.0.extend(format!("[{first},{second}]").as_bytes());
  }

  fn tally(&mut self, name: &str, tally: &Tally) {
    self.0.extend(name.as_bytes());
    let Tally { count, total } = tally;
    self.0.extend(format!("[{count},\"{total}\"]").as_bytes());
  }

  fn base64(&mut self, bytes: &[u8]) {
    self.quoted(STANDARD.encode(bytes));
  }

  fn end(mut self) -> Vec<u8> {
    self.0.extend(b"}\n");
    self.0
  }
}
