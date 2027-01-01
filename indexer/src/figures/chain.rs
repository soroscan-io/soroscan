//! Asks contracts what they say, without a transaction.

use std::collections::BTreeMap;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use jiff::{SignedDuration, Timestamp};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use stellar_xdr::{
  ContractDataDurability, ContractExecutable, ContractId, Hash, HostFunction, InvokeContractArgs,
  InvokeHostFunctionOp, LedgerEntryData, LedgerKey, LedgerKeyContractCode, LedgerKeyContractData,
  Limits, Memo, MuxedAccount, Operation, OperationBody, Preconditions, ReadXdr, ScAddress,
  ScSymbol, ScVal, SequenceNumber, Transaction, TransactionEnvelope, TransactionExt,
  TransactionV1Envelope, Uint256, WriteXdr,
};
use tokio::sync::Mutex;
use tokio::time::{Instant, sleep, sleep_until};

use super::kind::Role;
use super::values::{bytes, contract, field, own_name, stored};
use crate::error::{Error, Result};
use crate::lake::xdr_limits;
use crate::remote::Rpc;
use crate::transaction::code::functions;

/// Less than three requests a second.
const BETWEEN_REQUESTS: Duration = Duration::from_millis(350);
const FIRST_PAUSE: Duration = Duration::from_secs(2);
const ATTEMPTS: u32 = 5;
const INSTANCES_AT_ONCE: usize = 100;
/// They are up to 128 KB each.
const CODES_AT_ONCE: usize = 10;
/// Far more than any known answer has, as base64.
const LONGEST_ANSWER: usize = 1 << 20;
const TOO_LONG: &str = "its answer is too long";
const LONGEST_REASON: usize = 200;
/// A server that is further behind tells of the past.
const OLDEST: SignedDuration = SignedDuration::from_mins(5);

/// What a contract answered, or why it did not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
  pub ledger: u32,
  pub value: std::result::Result<ScVal, String>,
}

/// What a contract says of itself in its own entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Program {
  /// The hash of its code.
  pub code: [u8; 32],
  /// The ledger that wrote this entry, so the code is not newer.
  pub since: u32,
  pub name: Option<String>,
  /// The pool or vault to which it brings the money of others.
  pub pool: Option<String>,
  /// What may be hashes of code that it gives to the contracts it makes.
  pub hashes: Vec<[u8; 32]>,
}

pub trait Chain {
  /// Fails only when no server answers.
  fn call(
    &self,
    contract: [u8; 32],
    function: &str,
    arguments: Vec<ScVal>,
  ) -> impl Future<Output = Result<Answer>>;
}

struct Turn {
  server: usize,
  next: Instant,
  /// No server may answer for an earlier ledger.
  ledger: u32,
  requests: u32,
}

/// Asks one server after the other, slowly, and the next one after a failure.
pub struct Servers {
  servers: Vec<Rpc>,
  first_pause: Duration,
  turn: Mutex<Turn>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Simulated {
  latest_ledger: u32,
  error: Option<String>,
  #[serde(default)]
  results: Vec<Returned>,
}

#[derive(Deserialize)]
struct Returned {
  xdr: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entries {
  latest_ledger: u32,
  entries: Option<Vec<Entry>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
  xdr: String,
  last_modified_ledger_seq: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Latest {
  sequence: u32,
  close_time: String,
}

trait Dated {
  fn ledger(&self) -> u32;
}

impl Dated for Simulated {
  fn ledger(&self) -> u32 {
    self.latest_ledger
  }
}

impl Dated for Entries {
  fn ledger(&self) -> u32 {
    self.latest_ledger
  }
}

impl Servers {
  pub fn new(servers: Vec<Rpc>) -> Self {
    Self::with_pause(servers, FIRST_PAUSE)
  }

  /// Waits for `first_pause` after a failure, and twice as long after each
  /// further one.
  pub fn with_pause(servers: Vec<Rpc>, first_pause: Duration) -> Self {
    let turn = Turn {
      server: 0,
      next: Instant::now(),
      ledger: 0,
      requests: 0,
    };
    Self {
      servers,
      first_pause,
      turn: Mutex::new(turn),
    }
  }

  /// How many requests were made so far.
  pub async fn requests(&self) -> u32 {
    self.turn.lock().await.requests
  }

  /// The ledger that `catch_up` found.
  pub async fn newest(&self) -> u32 {
    self.turn.lock().await.ledger
  }

  /// Finds a server that keeps up with the network. Until the next time no
  /// answer may be older than what it knows, and a wrong number of one server
  /// lasts no longer either.
  pub async fn catch_up(&self) -> Result<()> {
    let mut turn = self.turn.lock().await;
    let mut failure = no_server();
    for _ in &self.servers {
      match self.latest(&mut turn).await {
        Ok(ledger) => {
          turn.ledger = ledger;
          return Ok(());
        }
        Err(error) => failure = error,
      }
      self.move_on(&mut turn);
    }
    Err(failure)
  }

  async fn latest(&self, turn: &mut Turn) -> Result<u32> {
    let latest: Latest = self.once(turn, "getLatestLedger", &json!({})).await?;
    let closed_at = latest.close_time.parse().ok();
    let closed_at = closed_at.and_then(|second| Timestamp::from_second(second).ok());
    let is_new = |closed_at| Timestamp::now().duration_since(closed_at) <= OLDEST;
    if !closed_at.is_some_and(is_new) {
      let reason = format!("rpc: ledger {} is too old", latest.sequence);
      return Err(Error::Unexpected(reason));
    }
    Ok(latest.sequence)
  }

  fn move_on(&self, turn: &mut Turn) {
    let next = turn.server.saturating_add(1);
    turn.server = next.checked_rem(self.servers.len()).unwrap_or(0);
  }

  async fn once<T: DeserializeOwned>(
    &self,
    turn: &mut Turn,
    method: &str,
    params: &Value,
  ) -> Result<T> {
    sleep_until(turn.next).await;
    let now = Instant::now();
    turn.requests = turn.requests.saturating_add(1);
    turn.next = now.checked_add(BETWEEN_REQUESTS).unwrap_or(now);
    let server = self.servers.get(turn.server).ok_or_else(no_server)?;
    server.ask(method, params.clone()).await
  }

  async fn ask<T: DeserializeOwned + Dated>(&self, method: &str, params: Value) -> Result<T> {
    let mut turn = self.turn.lock().await;
    let mut pause = self.first_pause;
    let mut failure = no_server();
    for attempt in 1..=ATTEMPTS {
      match self.once::<T>(&mut turn, method, &params).await {
        Ok(answer) if answer.ledger() >= turn.ledger => return Ok(answer),
        Ok(answer) => {
          let reason = format!("rpc: ledger {} is too old", answer.ledger());
          failure = Error::Unexpected(reason);
        }
        // the next server would only send as much
        Err(error @ Error::TooLarge(_)) => return Err(error),
        Err(error) => failure = error,
      }
      self.move_on(&mut turn);
      if attempt < ATTEMPTS {
        sleep(pause).await;
        pause = pause.saturating_mul(2);
      }
    }
    Err(failure)
  }

  /// What the network keeps under these keys now, at most a hundred of them,
  /// and since which ledger. What it does not keep is left out.
  pub async fn entries(&self, keys: &[LedgerKey]) -> Result<Vec<(LedgerEntryData, u32)>> {
    let keys = keys
      .iter()
      .map(|key| Ok(STANDARD.encode(key.to_xdr(Limits::none())?)));
    let keys = keys.collect::<Result<Vec<String>>>()?;
    let answer: Entries = self.ask("getLedgerEntries", json!({"keys": keys})).await?;
    let entries = answer.entries.into_iter().flatten();
    let entry = |entry: Entry| Ok((decoded(&entry.xdr)?, entry.last_modified_ledger_seq));
    entries.map(entry).collect()
  }

  /// What each of these contracts runs, without those that run no code of
  /// their own.
  pub async fn programs_of(&self, contracts: &[[u8; 32]]) -> Result<BTreeMap<[u8; 32], Program>> {
    let mut programs = BTreeMap::new();
    for some in contracts.chunks(INSTANCES_AT_ONCE) {
      let keys: Vec<LedgerKey> = some.iter().map(|id| instance_key(*id)).collect();
      for (entry, since) in self.entries(&keys).await? {
        if let LedgerEntryData::ContractData(data) = entry
          && let ScAddress::Contract(id) = &data.contract
          && let Some(program) = program(&data.val, since)
        {
          programs.insert(id.0.0, program);
        }
      }
    }
    Ok(programs)
  }

  /// What the contracts that run these codes can be asked for.
  pub async fn roles_of(
    &self,
    codes: impl Iterator<Item = [u8; 32]>,
  ) -> Result<BTreeMap<[u8; 32], Option<Role>>> {
    let mut roles = BTreeMap::new();
    let keys =
      codes.map(|hash| LedgerKey::ContractCode(LedgerKeyContractCode { hash: Hash(hash) }));
    let keys: Vec<LedgerKey> = keys.collect();
    for some in keys.chunks(CODES_AT_ONCE) {
      for (entry, _) in self.entries(some).await? {
        if let LedgerEntryData::ContractCode(code) = entry {
          let functions = functions(code.code.as_slice());
          roles.insert(code.hash.0, functions.as_ref().and_then(Role::of));
        }
      }
    }
    Ok(roles)
  }
}

fn program(instance: &ScVal, since: u32) -> Option<Program> {
  let ScVal::ContractInstance(own) = instance else {
    return None;
  };
  let ContractExecutable::Wasm(hash) = &own.executable else {
    return None;
  };
  let settings = stored(instance, "Config").ok();
  let place = |name| contract(field(settings?, name).ok()?).ok();
  let entries = own.storage.iter().flat_map(|storage| storage.iter());
  let hash_in = |value: &ScVal| <[u8; 32]>::try_from(bytes(value).ok()?).ok();
  Some(Program {
    code: hash.0,
    since,
    name: own_name(instance),
    pool: place("pool").or_else(|| place("target")),
    hashes: entries.filter_map(|entry| hash_in(&entry.val)).collect(),
  })
}

impl Chain for Servers {
  async fn call(
    &self,
    contract: [u8; 32],
    function: &str,
    arguments: Vec<ScVal>,
  ) -> Result<Answer> {
    let transaction = question(contract, function, arguments)?;
    let transaction = STANDARD.encode(transaction.to_xdr(Limits::none())?);
    let params = json!({"transaction": transaction});
    match self.ask::<Simulated>("simulateTransaction", params).await {
      Ok(answer) => Ok(Answer {
        ledger: answer.latest_ledger,
        value: value_of(answer),
      }),
      Err(Error::TooLarge(_)) => Ok(Answer {
        ledger: self.newest().await,
        value: Err(TOO_LONG.to_owned()),
      }),
      Err(error) => Err(error),
    }
  }
}

fn no_server() -> Error {
  Error::Unexpected("no server is named".to_owned())
}

fn value_of(answer: Simulated) -> std::result::Result<ScVal, String> {
  if let Some(error) = answer.error {
    let first = error.lines().next().unwrap_or_default();
    return Err(first.chars().take(LONGEST_REASON).collect());
  }
  let returned = answer.results.into_iter().next();
  let returned = returned.ok_or("it returned nothing")?;
  if returned.xdr.len() > LONGEST_ANSWER {
    return Err(TOO_LONG.to_owned());
  }
  decoded(&returned.xdr).map_err(|error| error.to_string())
}

fn decoded<T: ReadXdr>(text: &str) -> Result<T> {
  let raw = STANDARD.decode(text);
  let raw = raw.map_err(|_| Error::Unexpected("an answer is no base64".to_owned()))?;
  Ok(T::from_xdr(&raw, xdr_limits(&raw))?)
}

pub fn instance_key(contract: [u8; 32]) -> LedgerKey {
  LedgerKey::ContractData(LedgerKeyContractData {
    contract: ScAddress::Contract(ContractId(Hash(contract))),
    key: ScVal::LedgerKeyContractInstance,
    durability: ContractDataDurability::Persistent,
  })
}

// nobody has to sign what is only asked, so it comes from no account
fn question(
  contract: [u8; 32],
  function: &str,
  arguments: Vec<ScVal>,
) -> Result<TransactionEnvelope> {
  let call = InvokeContractArgs {
    contract_address: ScAddress::Contract(ContractId(Hash(contract))),
    function_name: ScSymbol(function.try_into()?),
    args: arguments.try_into()?,
  };
  let operation = Operation {
    source_account: None,
    body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
      host_function: HostFunction::InvokeContract(call),
      auth: Vec::new().try_into()?,
    }),
  };
  let tx = Transaction {
    source_account: MuxedAccount::Ed25519(Uint256([0; 32])),
    fee: 100,
    seq_num: SequenceNumber(1),
    cond: Preconditions::None,
    memo: Memo::None,
    operations: vec![operation].try_into()?,
    ext: TransactionExt::V0,
  };
  Ok(TransactionEnvelope::Tx(TransactionV1Envelope {
    tx,
    signatures: Vec::new().try_into()?,
  }))
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::figures::values::made::{self, address, int};
  use crate::figures::values::variant;
  use axum::extract::State;
  use axum::routing::post;
  use axum::{Json, Router};
  use std::sync::{Arc, Mutex as Lock};
  use tokio::net::TcpListener;

  /// Gives one answer after the other, and the last one from then on.
  #[derive(Clone, Default)]
  struct Fake {
    answers: Arc<Lock<Vec<Value>>>,
    asked: Arc<Lock<Vec<Value>>>,
  }

  async fn say(State(fake): State<Fake>, Json(question): Json<Value>) -> Json<Value> {
    fake.asked.lock().unwrap().push(question);
    let mut answers = fake.answers.lock().unwrap();
    let answer = if answers.len() > 1 {
      answers.remove(0)
    } else {
      answers[0].clone()
    };
    Json(answer)
  }

  async fn server(answers: Vec<Value>) -> (Fake, Rpc) {
    let fake = Fake::default();
    *fake.answers.lock().unwrap() = answers;
    let app = Router::new().route("/", post(say)).with_state(fake.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (fake, Rpc::new(&url).unwrap())
  }

  fn encoded(value: &impl WriteXdr) -> String {
    STANDARD.encode(value.to_xdr(Limits::none()).unwrap())
  }

  fn returned(ledger: u32, value: &ScVal) -> Value {
    json!({"result": {"latestLedger": ledger, "results": [{"xdr": encoded(value), "auth": []}]}})
  }

  fn latest(ledger: u32, age: i64) -> Value {
    let closed_at = Timestamp::now().as_second() - age;
    json!({"result": {"sequence": ledger, "closeTime": closed_at.to_string()}})
  }

  #[tokio::test]
  async fn a_contract_is_asked_with_a_transaction_that_nobody_signs() {
    let (fake, rpc) = server(vec![returned(5, &int(7))]).await;
    let chain = Servers::new(vec![rpc]);
    let answer = chain.call([3; 32], "get", vec![address(4)]).await.unwrap();
    assert_eq!((answer.ledger, answer.value), (5, Ok(int(7))));
    let asked = fake.asked.lock().unwrap();
    assert_eq!(asked[0]["method"], "simulateTransaction");
    let sent = asked[0]["params"]["transaction"].as_str().unwrap();
    let TransactionEnvelope::Tx(sent) = decoded(sent).unwrap() else {
      panic!("another form");
    };
    assert!(sent.signatures.is_empty());
    let OperationBody::InvokeHostFunction(invoke) = &sent.tx.operations[0].body else {
      panic!("another operation");
    };
    let HostFunction::InvokeContract(call) = &invoke.host_function else {
      panic!("another function");
    };
    assert_eq!(ScVal::Address(call.contract_address.clone()), address(3));
    assert_eq!(call.function_name.0.as_slice(), b"get");
    assert_eq!(call.args.as_slice(), [address(4)]);
  }

  #[tokio::test]
  async fn a_contract_that_fails_is_no_failure_of_the_server() {
    let failed = json!({"result": {"latestLedger": 5, "error": "trapped\nand a long story"}});
    let nothing = json!({"result": {"latestLedger": 5, "results": []}});
    let (fake, rpc) = server(vec![failed, nothing]).await;
    let chain = Servers::new(vec![rpc]);
    let first = chain.call([3; 32], "get", Vec::new()).await.unwrap();
    assert_eq!(first.value, Err("trapped".to_owned()));
    let second = chain.call([3; 32], "get", Vec::new()).await.unwrap();
    assert_eq!(second.value, Err("it returned nothing".to_owned()));
    assert_eq!(fake.asked.lock().unwrap().len(), 2);
  }

  #[tokio::test]
  async fn the_next_server_is_asked_when_one_is_behind_or_fails() {
    let (_, new) = server(vec![latest(100, 5), json!({"error": {"message": "busy"}})]).await;
    let (_, old) = server(vec![returned(99, &int(1)), returned(100, &int(2))]).await;
    let chain = Servers::new(vec![new, old]);
    chain.catch_up().await.unwrap();
    assert_eq!(chain.newest().await, 100);
    let start = Instant::now();
    let answer = chain.call([3; 32], "get", Vec::new()).await.unwrap();
    assert_eq!((answer.ledger, answer.value), (100, Ok(int(2))));
    assert!(start.elapsed() >= FIRST_PAUSE);
    // one that found the ledger, and four until the answer
    assert_eq!(chain.requests().await, 5);
  }

  #[tokio::test]
  async fn a_wrong_ledger_of_one_server_does_not_last() {
    let (_, wrong) = server(vec![latest(u32::MAX, 5), latest(100, 5)]).await;
    let chain = Servers::new(vec![wrong]);
    chain.catch_up().await.unwrap();
    assert_eq!(chain.newest().await, u32::MAX);
    chain.catch_up().await.unwrap();
    assert_eq!(chain.newest().await, 100);
  }

  #[tokio::test]
  async fn an_answer_that_is_too_large_is_a_failure_of_the_contract() {
    let app = Router::new().route("/", post(|| async { "x".repeat(33 << 20) }));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    let chain = Servers::new(vec![Rpc::new(&url).unwrap()]);
    let answer = chain.call([3; 32], "get", Vec::new()).await.unwrap();
    assert_eq!(answer.value, Err(TOO_LONG.to_owned()));
    assert_eq!(chain.requests().await, 1);
  }

  #[tokio::test]
  async fn a_server_that_stands_still_is_left_out() {
    let (_, still) = server(vec![latest(100, 3600)]).await;
    let (_, alive) = server(vec![latest(90, 5)]).await;
    let chain = Servers::new(vec![still.clone(), alive]);
    chain.catch_up().await.unwrap();
    assert_eq!(chain.newest().await, 90);
    assert!(Servers::new(vec![still]).catch_up().await.is_err());
    assert!(Servers::new(Vec::new()).catch_up().await.is_err());
  }

  #[test]
  fn a_contract_says_to_which_pool_it_brings_money() {
    let config = variant("Config").unwrap();
    let of = |name, place| {
      let settings = made::record(&[(name, place)]);
      program(&made::instance(&[(config.clone(), settings)]), 7).unwrap()
    };
    let known = of("pool", address(5));
    assert_eq!(of("target", address(5)), known);
    assert_eq!(of("asset", address(5)).pool, None);
    assert_eq!((known.code, known.name), ([9; 32], None));
    assert_eq!(
      Some(ScVal::Address(known.pool.unwrap().parse().unwrap())),
      Some(address(5))
    );
    assert_eq!(of("pool", int(5)).pool, None);
    assert_eq!(program(&int(5), 7), None);
  }

  #[test]
  fn a_factory_tells_which_code_it_installs() {
    let row = |length| ScVal::Bytes(vec![5; length].try_into().unwrap());
    let factory = made::instance(&[(int(1), row(32)), (int(2), row(31)), (int(3), int(5))]);
    let program = program(&factory, 7).unwrap();
    assert_eq!((program.hashes, program.since), (vec![[5; 32]], 7));
  }

  #[test]
  fn what_is_no_answer_is_told() {
    let answer = |xdr: String| {
      value_of(Simulated {
        latest_ledger: 1,
        error: None,
        results: vec![Returned { xdr }],
      })
    };
    assert_eq!(answer(encoded(&int(7))), Ok(int(7)));
    assert!(answer("%".to_owned()).is_err());
    assert!(answer(STANDARD.encode([1, 2, 3])).is_err());
    let long = answer("A".repeat(LONGEST_ANSWER + 1));
    assert_eq!(long, Err("its answer is too long".to_owned()));
  }
}
