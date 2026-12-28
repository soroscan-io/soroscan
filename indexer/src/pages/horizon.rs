//! What a public Horizon server knows about one thing.
//!
//! It answers so many questions an hour for all who come from one address, and
//! the rest of the server needs them too. So it is asked at most 1,000 times in
//! any 60 minutes, 16 at once, only when the caller may, and once for each thing
//! however many wait for it. An answer that comes too late for them is kept for
//! the next one.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use jiff::{SignedDuration, Timestamp};
use reqwest::{Client, StatusCode, Url};
use serde_json::Value;
use tokio::sync::watch;

use super::address::Token;
use super::operation::{Piece, sentence};
use super::recent::Recent;
use super::words::parts_of;
use crate::error::{Error, Result};
use crate::remote::{USER_AGENT, read_limited};

const AN_HOUR: SignedDuration = SignedDuration::from_hours(1);
const MOST_ASKED: usize = 1000;
const MOST_AT_ONCE: usize = 16;
const REST: SignedDuration = SignedDuration::from_mins(10);
const MOST_KEPT: usize = 2000;
const MAX_BYTES: usize = 1 << 20;
const PATIENCE: Duration = Duration::from_secs(8);

const FOR_GOOD: SignedDuration = SignedDuration::from_hours(24); // it never changes
const FOR_NOW: SignedDuration = SignedDuration::from_mins(10);
const SHORTLY: SignedDuration = SignedDuration::from_mins(1);

/// A thing to ask about.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Question {
  Transaction(String),
  Account(String),
  Token(Token),
  Ledger(u32),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fact {
  Transaction {
    /// What its first operation did.
    did: Vec<Piece>,
    succeeded: bool,
    ledger: u32,
    closed_at: Timestamp,
    memo: Option<String>,
  },
  Account {
    xlm: u128,
    /// How many other tokens it has any of.
    tokens: u64,
    /// The one that it names, which can be any text.
    website: Option<String>,
  },
  Token {
    holders: u64,
    supply: u128,
    /// The one that its issuer names, which can be any text.
    website: Option<String>,
  },
  Ledger {
    succeeded: u64,
    failed: u64,
    operations: u64,
    closed_at: Timestamp,
  },
  /// There is no such thing, as far as the server knows.
  Missing,
  /// Older than what the server keeps, so it says nothing about it.
  TooOld,
}

impl Question {
  fn path(&self) -> String {
    match self {
      Self::Transaction(hash) => {
        format!("/transactions/{hash}/operations?order=asc&limit=1&join=transactions")
      }
      Self::Account(address) => format!("/accounts/{address}"),
      Self::Token(Token { code, issuer }) => {
        format!("/assets?asset_code={code}&asset_issuer={issuer}&limit=1")
      }
      Self::Ledger(sequence) => format!("/ledgers/{sequence}"),
    }
  }

  fn read(&self, body: &Value) -> Option<Fact> {
    match self {
      Self::Transaction(_) => transaction(record(body)?),
      Self::Account(_) => account(body),
      Self::Token(_) => match record(body) {
        Some(record) => token(record),
        None => records(body).map(|_| Fact::Missing),
      },
      Self::Ledger(_) => ledger(body),
    }
  }

  fn kept(&self, fact: &Fact) -> SignedDuration {
    match (self, fact) {
      (_, Fact::Missing) => SHORTLY,
      (Self::Transaction(_) | Self::Ledger(_), _) => FOR_GOOD,
      (Self::Account(_) | Self::Token(_), _) => FOR_NOW,
    }
  }
}

fn records(body: &Value) -> Option<&Vec<Value>> {
  body.get("_embedded")?.get("records")?.as_array()
}

fn record(body: &Value) -> Option<&Value> {
  records(body)?.first()
}

fn text(value: &Value, field: &str) -> Option<String> {
  Some(value.get(field)?.as_str()?.to_owned())
}

fn moment(value: &Value, field: &str) -> Option<Timestamp> {
  text(value, field)?.parse().ok()
}

fn transaction(operation: &Value) -> Option<Fact> {
  let transaction = operation.get("transaction")?;
  let operations = transaction.get("operation_count")?.as_u64()?;
  Some(Fact::Transaction {
    did: sentence(operation, operations.saturating_sub(1))?,
    succeeded: transaction.get("successful")?.as_bool()?,
    ledger: transaction.get("ledger")?.as_u64()?.try_into().ok()?,
    closed_at: moment(transaction, "created_at")?,
    memo: text(transaction, "memo"),
  })
}

fn account(body: &Value) -> Option<Fact> {
  let balances = body.get("balances")?.as_array()?;
  let kind = |balance: &Value| Some(balance.get("asset_type")?.as_str()?.to_owned());
  let amount = |balance: &Value| parts_of(balance.get("balance")?.as_str()?);
  let is_xlm = |balance: &&Value| kind(balance).as_deref() == Some("native");
  // a share of a pool is no token
  let is_token = |balance: &&Value| {
    kind(balance).is_some_and(|kind| kind.starts_with("credit_"))
      && amount(balance).is_some_and(|amount| amount > 0)
  };
  Some(Fact::Account {
    xlm: amount(balances.iter().find(is_xlm)?)?,
    tokens: balances.iter().filter(is_token).count().try_into().ok()?,
    website: text(body, "home_domain"),
  })
}

// only as part of a link to a file there
fn website_of(record: &Value) -> Option<String> {
  let link = text(record.get("_links")?.get("toml")?, "href")?;
  let website = link.strip_prefix("https://")?;
  let website = website.strip_suffix("/.well-known/stellar.toml")?;
  Some(website.to_owned())
}

fn token(record: &Value) -> Option<Fact> {
  let accounts = record.get("accounts")?;
  let balances = record.get("balances")?;
  let states = [
    "authorized",
    "authorized_to_maintain_liabilities",
    "unauthorized",
  ];
  let count = |state: &str| accounts.get(state).and_then(Value::as_u64);
  let amount = |of: &Value, field: &str| {
    of.get(field)
      .and_then(Value::as_str)
      .map_or(Some(0), parts_of)
  };
  let places = [
    "contracts_amount",
    "liquidity_pools_amount",
    "claimable_balances_amount",
  ];
  let held = states.iter().map(|state| amount(balances, state));
  let elsewhere = places.iter().map(|place| amount(record, place));
  Some(Fact::Token {
    holders: states
      .iter()
      .map(|state| count(state).unwrap_or(0))
      .fold(0, u64::saturating_add),
    supply: held
      .chain(elsewhere)
      .try_fold(0, |sum: u128, amount| sum.checked_add(amount?))?,
    website: website_of(record),
  })
}

fn ledger(body: &Value) -> Option<Fact> {
  let count = |field: &str| body.get(field)?.as_u64();
  Some(Fact::Ledger {
    succeeded: count("successful_transaction_count")?,
    failed: count("failed_transaction_count")?,
    operations: count("operation_count")?,
    closed_at: moment(body, "closed_at")?,
  })
}

/// How often the server may still be asked.
#[derive(Default)]
struct Budget {
  asked: VecDeque<Timestamp>,
  rests_until: Option<Timestamp>,
}

impl Budget {
  fn take(&mut self, now: Timestamp) -> bool {
    let is_over = |asked: &Timestamp| now.duration_since(*asked) >= AN_HOUR;
    while self.asked.front().is_some_and(is_over) {
      self.asked.pop_front();
    }
    let rests = self.rests_until.is_some_and(|until| now < until);
    let may_ask = !rests && self.asked.len() < MOST_ASKED;
    if may_ask {
      self.asked.push_back(now);
    }
    may_ask
  }
}

type Answer = Option<Arc<Fact>>;

struct Shared {
  client: Client,
  url: String,
  budget: Mutex<Budget>,
  kept: Recent<Question, Arc<Fact>>,
  /// The questions that are on their way.
  asking: Mutex<HashMap<Question, watch::Receiver<Option<Answer>>>>,
}

#[derive(Clone)]
pub struct Horizon(Arc<Shared>);

impl Horizon {
  pub fn new(url: &Url) -> Result<Self> {
    Ok(Self(Arc::new(Shared {
      client: Client::builder()
        .user_agent(USER_AGENT)
        .timeout(PATIENCE)
        .connect_timeout(PATIENCE)
        .build()?,
      url: url.as_str().trim_end_matches('/').to_owned(),
      budget: Mutex::default(),
      kept: Recent::new(MOST_KEPT),
      asking: Mutex::default(),
    })))
  }

  /// What is known already. Only with `may_ask` it is found out, for which the
  /// caller waits as long as it likes.
  pub async fn fact(&self, question: Question, may_ask: bool) -> Answer {
    if let Some(known) = self.0.kept.get(&question) {
      return Some(known);
    }
    if !may_ask {
      return None;
    }
    let mut answer = self.ask(question)?;
    let answer = answer.wait_for(Option::is_some).await.ok()?;
    answer.clone().flatten()
  }

  // None when the server may not be asked any more
  fn ask(&self, question: Question) -> Option<watch::Receiver<Option<Answer>>> {
    let shared = Arc::clone(&self.0);
    let mut asking = lock(&shared.asking);
    if let Some(answer) = asking.get(&question) {
      return Some(answer.clone());
    }
    if asking.len() >= MOST_AT_ONCE || !lock(&shared.budget).take(Timestamp::now()) {
      return None;
    }
    let (sender, receiver) = watch::channel(None);
    asking.insert(question.clone(), receiver.clone());
    drop(asking);
    // goes on when nobody waits any more
    tokio::spawn(async move {
      let answer = shared.answer(&question).await;
      if let Err(error) = &answer {
        eprintln!("pages: horizon: {error}");
      }
      let fact = answer.ok().map(Arc::new);
      if let Some(fact) = &fact {
        let kept = question.kept(fact);
        shared.kept.put(question.clone(), Arc::clone(fact), kept);
      }
      lock(&shared.asking).remove(&question);
      let _ = sender.send(Some(fact)); // they may all have left
    });
    Some(receiver)
  }
}

impl Shared {
  async fn answer(&self, question: &Question) -> Result<Fact> {
    let failed = |reason: String| Error::Usage(format!("{}: {reason}", question.path()));
    let url = format!("{}{}", self.url, question.path());
    let response = self.client.get(url).send().await?;
    match response.status() {
      StatusCode::OK => {}
      StatusCode::NOT_FOUND => return Ok(Fact::Missing),
      StatusCode::GONE => return Ok(Fact::TooOld),
      status => {
        if status == StatusCode::TOO_MANY_REQUESTS {
          let until = Timestamp::now().checked_add(REST).ok();
          lock(&self.budget).rests_until = until;
        }
        return Err(failed(format!("answered {status}")));
      }
    }
    let body = read_limited(response, MAX_BYTES).await?;
    let body = body.ok_or_else(|| failed("too large".to_owned()))?;
    let body = serde_json::from_slice(&body)?;
    let unknown = || failed("has another shape".to_owned());
    question.read(&body).ok_or_else(unknown)
  }
}

// what these locks guard is complete between any two changes
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn asks_no_more_than_so_often_in_any_hour() {
    let mut budget = Budget::default();
    let start: Timestamp = "2026-12-28T00:00:00Z".parse().unwrap();
    let at = |seconds| start + SignedDuration::from_secs(seconds);
    for second in 0..1000 {
      assert!(budget.take(at(second)), "{second}");
    }
    assert!(!budget.take(at(1000)));
    assert!(!budget.take(at(3599)));
    // the first one is an hour ago, the second one not yet
    assert!(budget.take(at(3600)));
    assert!(!budget.take(at(3600)));

    let mut budget = Budget {
      rests_until: Some(at(600)),
      ..Budget::default()
    };
    assert!(!budget.take(at(599)));
    assert!(budget.take(at(600)));
  }

  #[test]
  fn an_account_holds_xlm_and_tokens_it_has_any_of() {
    let token = |balance: &str| json!({"balance": balance, "asset_type": "credit_alphanum4"});
    let body = json!({"balances": [
      token("0.0000000"),
      token("0.0000001"),
      token("922337203685.4775807"),
      {"balance": "5.0000000", "asset_type": "liquidity_pool_shares"},
      {"balance": "12.5000000", "asset_type": "native"},
    ]});
    let holds = Fact::Account {
      xlm: 125_000_000,
      tokens: 2,
      website: None,
    };
    assert_eq!(account(&body), Some(holds));
    assert_eq!(account(&json!({"balances": []})), None);
    assert_eq!(account(&json!({"balances": "none"})), None);
  }

  #[test]
  fn a_supply_is_all_that_exists_wherever_it_is() {
    let mut record = json!({
      "accounts": {"authorized": 5, "authorized_to_maintain_liabilities": 1, "unauthorized": 2},
      "balances": {
        "authorized": "100.0000000",
        "authorized_to_maintain_liabilities": "20.0000000",
        "unauthorized": "3.0000000",
      },
      "contracts_amount": "0.4000000",
      "liquidity_pools_amount": "0.0500000",
      "claimable_balances_amount": "0.0060000",
    });
    let exists = Fact::Token {
      holders: 8,
      supply: 1_234_560_000,
      website: None,
    };
    assert_eq!(token(&record), Some(exists));
    record["contracts_amount"] = json!("a lot");
    assert_eq!(token(&record), None);
  }
}
