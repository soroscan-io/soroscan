use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use stellar_xdr::{LedgerCloseMeta, TransactionMeta};
use tokio::net::TcpListener;

use super::answer::Answer;
use super::code::{Check, Code, ErrorName};
use super::contracts::{Contract, Known, Runs, Unit};
use super::failure::Sentences;
use super::find::{NoAnswer, Older, Transactions};
use super::reading::Reading;
use super::signatures::{Kind, Proof};
use super::testnet::Testnet;
use crate::args::hex;
use crate::history::reader::{Lake, SingleLedgers};
use crate::lake::{decode, fixture, object_key};
use crate::network::Network;
use crate::post_quantum::find::Found;
use crate::remote::Rpc;

// compared with two other readers before they were kept
const CASES: &str = include_str!("../../tests/fixtures/transactions.json");

const PAYMENT: &str = "8cf2c5e7530074a85a3f00e69f8ced4b424796f936ca4e68ec2e409c8a24990d";
const OWN_TOKEN: &str = "3d023a100d35956483a10f87746f76ac1017970244defedc0869fc4ecb45a975";
const STOPPED: &str = "e2fa8c8d8660b4e2a1c3323f4ae0c009b2aa1f8d9b93ddfaac152ae146b058c3";
const SMART_ACCOUNT: &str = "3b2583fd7b0d805ae507f8f43f008046f47888771e2d701babf5d7da56770867";

fn cases() -> HashMap<String, Value> {
  let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
  let hash = |case: &Value| case["transaction_hash"].as_str().unwrap().to_owned();
  cases.into_iter().map(|case| (hash(&case), case)).collect()
}

fn bytes(hash: &str) -> [u8; 32] {
  crate::api::parse_hash(hash).unwrap()
}

fn reading(hash: &str) -> Reading {
  let ledger = cases()[hash]["ledger"].as_u64().unwrap();
  let ledger = u32::try_from(ledger).unwrap();
  let found = Reading::find(Network::Mainnet, ledger, &fixture(ledger), bytes(hash));
  found.unwrap().unwrap()
}

fn answer(reading: &Reading, known: &Known) -> Value {
  let sentences = Sentences::load().unwrap();
  let answer = Answer::new(reading, known, &sentences).unwrap();
  serde_json::to_value(&answer).unwrap()
}

fn knowing(contract: [u8; 32], runs: Runs, unit: Option<Unit>) -> Known {
  Known {
    contracts: HashMap::from([(contract, Contract { runs, unit })]),
    codes: HashMap::new(),
  }
}

#[test]
fn real_transactions_are_told_completely() {
  for (hash, wanted) in cases() {
    assert_eq!(answer(&reading(&hash), &Known::default()), wanted, "{hash}");
    // the one inside of a fee bump leads to the same answer
    if let Some(inner) = wanted["inner_transaction_hash"].as_str() {
      let ledger = u32::try_from(wanted["ledger"].as_u64().unwrap()).unwrap();
      let found = Reading::find(Network::Mainnet, ledger, &fixture(ledger), bytes(inner));
      assert_eq!(answer(&found.unwrap().unwrap(), &Known::default()), wanted);
    }
  }
}

#[test]
fn a_ledger_does_not_have_every_hash() {
  let found = Reading::find(
    Network::Mainnet,
    65_633_432,
    &fixture(65_633_432),
    bytes(PAYMENT),
  );
  assert!(found.unwrap().is_none());
}

#[test]
fn a_damaged_ledger_gives_no_answer() {
  let sequence = 65_633_433;
  let find =
    |ledger: &LedgerCloseMeta| Reading::find(Network::Mainnet, sequence, ledger, bytes(PAYMENT));
  assert!(find(&fixture(sequence)).is_ok());
  assert!(
    Reading::find(
      Network::Mainnet,
      sequence + 1,
      &fixture(sequence),
      bytes(PAYMENT)
    )
    .is_err()
  );

  let edits: [fn(&mut stellar_xdr::LedgerCloseMetaV2); 4] = [
    |ledger| ledger.ledger_header.header.scp_value.close_time.0 += 1,
    |ledger| {
      let mut all = ledger.tx_processing.to_vec();
      all[0].result.result.fee_charged += 1;
      ledger.tx_processing = all.try_into().unwrap();
    },
    |ledger| {
      let mut all = ledger.tx_processing.to_vec();
      all.pop();
      ledger.tx_processing = all.try_into().unwrap();
    },
    // the header does not cover these, but an answer needs their events
    |ledger| {
      let mut all = ledger.tx_processing.to_vec();
      for one in &mut all {
        one.tx_apply_processing = TransactionMeta::V3(Default::default());
      }
      ledger.tx_processing = all.try_into().unwrap();
    },
  ];
  for edit in edits {
    let LedgerCloseMeta::V2(mut ledger) = fixture(sequence) else {
      panic!("another version");
    };
    edit(&mut ledger);
    assert!(find(&LedgerCloseMeta::V2(ledger)).is_err());
  }
}

#[test]
fn a_token_of_its_own_is_counted_in_its_own_unit() {
  let reading = reading(OWN_TOKEN);
  let (contracts, codes) = reading.asks();
  assert_eq!((contracts.len(), codes.len()), (1, 0));
  let unit = Unit {
    decimals: 6,
    symbol: Some("GOLD".to_owned()),
  };
  let answer = answer(&reading, &knowing(contracts[0], Runs::Borrowed, Some(unit)));
  for sum in [&answer["transfers"][0], &answer["balance_changes"][0]] {
    let told = ["amount", "amount_raw", "decimals", "symbol", "asset"].map(|name| &sum[name]);
    let wanted = [
      json!("100"),
      json!("100000000"),
      json!(6),
      json!("GOLD"),
      json!(null),
    ];
    assert_eq!(told, wanted.each_ref());
  }
}

#[test]
fn an_error_has_the_name_that_its_code_gives_it() {
  let reading = reading(STOPPED);
  let (contracts, codes) = reading.asks();
  assert_eq!(contracts.len(), 1);
  let hash = codes[0];
  let named = |runs| {
    let mut known = knowing(contracts[0], runs, None);
    let error = ErrorName {
      number: 2006,
      name: "OutMinNotSatisfied".to_owned(),
      description: "Too little came out".to_owned(),
    };
    let code = Code {
      checks: Vec::new(),
      errors: vec![error],
    };
    known.codes = HashMap::from([(hash, code.clone()), ([7; 32], code)]);
    let failure = &answer(&reading, &known)["failure"];
    let name = failure["contract_error"]["name"].as_str();
    (
      name.map(str::to_owned),
      failure["reason"].as_str().unwrap().to_owned(),
    )
  };
  let (name, reason) = named(Runs::Code(hash));
  assert_eq!(name.as_deref(), Some("OutMinNotSatisfied"));
  assert_eq!(
    reason,
    "The contract stopped it with its own error: Out min not satisfied."
  );
  // it runs other code by now, where the number can mean something else
  assert_eq!(named(Runs::Code([7; 32])).0, None);
  assert_eq!(named(Runs::Borrowed).0, None);
}

#[test]
fn code_decides_what_a_smart_account_was_given() {
  let known = Proof::ForCode {
    length: 3309,
    label: None,
  };
  let with_key = Proof::ForCode {
    length: 1952 + 3309,
    label: None,
  };
  let all = [Check::Ed25519, Check::MlDsa65, Check::Secp256r1];
  for proof in [&known, &with_key] {
    assert_eq!(proof.kind(&all).name(), "ml_dsa_65");
    assert_eq!(proof.kind(&all).is_post_quantum(), Some(true));
    // anybody can send so many bytes
    assert_eq!(proof.kind(&[Check::Ed25519]).name(), "unknown");
  }
  // the size tells them apart where the code can check all three
  let any = [Check::MlDsa44, Check::MlDsa65, Check::MlDsa87];
  for (length, wanted) in [
    (2420, "ml_dsa_44"),
    (3309, "ml_dsa_65"),
    (4627, "ml_dsa_87"),
    (1312 + 2420, "ml_dsa_44"),
    (1952 + 3309, "ml_dsa_65"),
    (2592 + 4627, "ml_dsa_87"),
    (3310, "unknown"),
    (2508, "unknown"),
    (64, "unknown"),
  ] {
    let proof = Proof::ForCode {
      length,
      label: None,
    };
    assert_eq!(proof.kind(&any).name(), wanted, "{length}");
  }
  // a passkey can sign with it too, and its label says nothing about the key
  let labelled = |length| Proof::ForCode {
    length,
    label: Some(Check::Secp256r1),
  };
  assert_eq!(labelled(3309).kind(&all).name(), "ml_dsa_65");
  assert_eq!(labelled(3310).kind(&all).name(), "unknown");
  assert_eq!(labelled(3309).kind(&all[2..]).name(), "secp256r1");
  let short = |label| Proof::ForCode { length: 64, label };
  for (proof, checks, wanted) in [
    (short(None), &all[..1], "ed25519"),
    (short(None), &all, "unknown"),
    (short(Some(Check::Ed25519)), &all, "ed25519"),
    (short(Some(Check::Secp256r1)), &all, "secp256r1"),
    (short(Some(Check::Secp256r1)), &all[..1], "unknown"),
    (short(None), &[], "unknown"),
  ] {
    assert_eq!(proof.kind(checks).name(), wanted);
  }
}

#[test]
fn a_smart_account_is_read_signer_by_signer() {
  let reading = reading(SMART_ACCOUNT);
  assert_eq!(reading.signatures.len(), 3);
  assert!(!reading.asks().1.is_empty());
  let mut known = Known::default();
  for hash in &reading.codes {
    let code = Code {
      checks: vec![Check::Ed25519, Check::Secp256r1],
      errors: Vec::new(),
    };
    known.codes.insert(*hash, code);
  }
  let kind = &answer(&reading, &known)["signatures"][2]["type"];
  assert!(["ed25519", "secp256r1"].contains(&kind.as_str().unwrap()));
}

#[test]
fn a_signature_is_found_beside_its_key_or_packed_into_bytes() {
  let any = [
    Check::Ed25519,
    Check::Secp256r1,
    Check::MlDsa44,
    Check::MlDsa65,
    Check::MlDsa87,
  ];
  let kinds = |sequence, hash| {
    let found = Reading::find(Network::Mainnet, sequence, &fixture(sequence), bytes(hash));
    let signatures = found.unwrap().unwrap().signatures;
    let given = signatures
      .iter()
      .filter(|one| matches!(one.proof, Proof::ForCode { .. }));
    given
      .map(|one| one.proof.kind(&any).name())
      .collect::<Vec<_>>()
  };
  // a passkey whose fields are packed into bytes
  assert_eq!(
    kinds(
      66_132_010,
      "197da8879002f3d9d2863887deadad72fcba3a5d40fe4c604228b83d6417fe23",
    ),
    ["ml_dsa_44"]
  );
  // the other signer used LMS, which no contract can ask the network to check
  let mut hybrid = kinds(
    66_181_786,
    "040706b8f64b459f598439c2fa2ff7d25171a119bdaa0554aaebb3f8acce9f2a",
  );
  hybrid.sort_unstable();
  hybrid.dedup();
  assert_eq!(hybrid, ["ml_dsa_65", "unknown"]);
}

#[derive(Default)]
struct World {
  /// What the RPC server says: a ledger, nothing, or that it is broken.
  rpc: Option<Option<u32>>,
  horizon: Option<Option<u32>>,
  asked: Mutex<Vec<String>>,
}

async fn rpc(State(world): State<Arc<World>>, Json(question): Json<Value>) -> Response {
  let method = question["method"].as_str().unwrap().to_owned();
  world.asked.lock().unwrap().push(method.clone());
  let result = match (method.as_str(), world.rpc) {
    ("getTransaction", Some(Some(ledger))) => {
      json!({"status": "SUCCESS", "ledger": ledger, "oldestLedger": 65_600_000})
    }
    ("getTransaction", Some(None)) => json!({"status": "NOT_FOUND", "oldestLedger": 65_600_000}),
    _ => return StatusCode::BAD_GATEWAY.into_response(),
  };
  Json(json!({"jsonrpc": "2.0", "id": 1, "result": result})).into_response()
}

async fn horizon(State(world): State<Arc<World>>, Path(hash): Path<String>) -> Response {
  world.asked.lock().unwrap().push(hash);
  match world.horizon {
    Some(Some(ledger)) => Json(json!({"ledger": ledger})).into_response(),
    Some(None) => StatusCode::NOT_FOUND.into_response(),
    None => StatusCode::BAD_GATEWAY.into_response(),
  }
}

async fn ask(world: World, hash: &str) -> (Result<Answer, NoAnswer>, Vec<String>) {
  let world = Arc::new(world);
  let routes = Router::new()
    .route("/rpc", post(rpc))
    .route("/transactions/{hash}", get(horizon))
    .route(
      "/",
      get(|| async { Json(json!({"history_elder_ledger": 59})) }),
    )
    .with_state(Arc::clone(&world));
  let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
  let url = format!("http://{}", listener.local_addr().unwrap());
  tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });

  let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
  let ledgers = SingleLedgers::new(Lake::Folder(PathBuf::from(folder))).unwrap();
  let older = Older::horizon(url.parse().unwrap()).unwrap();
  let servers = vec![Rpc::new(&format!("{url}/rpc")).unwrap()];
  let mut transactions = Transactions::new(Network::Mainnet, servers, older, ledgers).unwrap();
  transactions.patience = std::time::Duration::ZERO;
  let answer = transactions.answer(bytes(hash)).await;
  let asked = world.asked.lock().unwrap().clone();
  (answer, asked)
}

fn ledger_of(answer: Result<Answer, NoAnswer>) -> u64 {
  let answer = serde_json::to_value(answer.unwrap()).unwrap();
  answer["ledger"].as_u64().unwrap()
}

#[tokio::test]
async fn whoever_names_the_ledger_is_not_believed() {
  let right = Some(Some(65_633_433));
  let wrong = Some(Some(65_633_432));
  let world = |rpc, horizon| World {
    rpc,
    horizon,
    ..World::default()
  };

  let (answer, asked) = ask(world(right, None), PAYMENT).await;
  assert_eq!(ledger_of(answer), 65_633_433);
  assert_eq!(asked, ["getTransaction"]);

  for rpc in [wrong, Some(None), None] {
    let (answer, asked) = ask(world(rpc, right), PAYMENT).await;
    assert_eq!(ledger_of(answer), 65_633_433);
    assert_eq!(asked, ["getTransaction", PAYMENT]);
    let (answer, _) = ask(world(rpc, wrong), PAYMENT).await;
    assert!(matches!(answer, Err(NoAnswer::Failed(_))));
    let (answer, _) = ask(world(rpc, None), PAYMENT).await;
    assert!(matches!(answer, Err(NoAnswer::Failed(_))));
  }
}

#[tokio::test]
async fn a_hash_that_nobody_knows_is_told_with_the_search() {
  let world = World {
    rpc: Some(None),
    horizon: Some(None),
    ..World::default()
  };
  let (answer, _) = ask(world, &hex(&[9; 32])).await;
  let first = match answer {
    Err(NoAnswer::Nowhere { first_ledger }) => first_ledger,
    _ => panic!("another answer"),
  };
  assert_eq!(first, 59);
}

#[tokio::test]
async fn a_ledger_that_the_archive_lacks_is_too_new() {
  let world = World {
    rpc: Some(Some(65_633_999)),
    ..World::default()
  };
  let (answer, _) = ask(world, PAYMENT).await;
  assert!(matches!(answer, Err(NoAnswer::TooNew)));
}

const SMART_ACCOUNT_ON_TESTNET: &str =
  "8fbe88da3663e19df1f5cff2448b960b4e63c22fcfbaafef7e3cba7a37338ae7";
const TESTNET_LEDGER: u32 = 6_470_253;

fn testnet_object() -> Vec<u8> {
  let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/testnet/2025-12-18/");
  std::fs::read(format!("{folder}{}", object_key(TESTNET_LEDGER))).unwrap()
}

#[test]
fn each_signer_of_an_account_counts_by_itself() {
  let ledger = decode(TESTNET_LEDGER, &testnet_object()).unwrap();
  let hash = bytes(SMART_ACCOUNT_ON_TESTNET);
  let find = |network| Reading::find(network, TESTNET_LEDGER, &ledger, hash).unwrap();
  let signatures = find(Network::Testnet).unwrap().signatures;
  let checks = [Check::Secp256r1, Check::MlDsa65];
  let kinds = signatures.iter().map(|one| one.proof.kind(&checks));
  let kinds: Vec<Kind> = kinds
    .filter(|kind| *kind != Kind::Of(Check::Ed25519))
    .collect();
  assert_eq!(kinds, [Check::MlDsa65, Check::Secp256r1].map(Kind::Of));

  // everybody signs for one network only
  assert!(find(Network::Mainnet).is_none());
  assert!(Found::read(TESTNET_LEDGER, &ledger).is_err());
}

#[tokio::test]
async fn testnet_is_read_from_its_newest_folder() {
  const FOLDERS: &str = "/v1.1/stellar/ledgers/testnet/";
  let answer = async |uri: axum::http::Uri| match uri.path() {
    "/" => {
      let days = ["2025-12-17", "2025-12-18"];
      let days = days.map(|day| format!("<Prefix>{}{day}/</Prefix>", &FOLDERS[1..]));
      Ok(days.concat().into_bytes())
    }
    path if path == format!("/transactions/{SMART_ACCOUNT_ON_TESTNET}") => {
      Ok(json!({"ledger": TESTNET_LEDGER}).to_string().into_bytes())
    }
    path if path == format!("{FOLDERS}2025-12-18/{}", object_key(TESTNET_LEDGER)) => {
      Ok(testnet_object())
    }
    _ => Err(StatusCode::NOT_FOUND),
  };
  let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
  let url: reqwest::Url = format!("http://{}", listener.local_addr().unwrap())
    .parse()
    .unwrap();
  let routes = Router::new().fallback(answer);
  tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });

  let testnet = Testnet::new(url.clone(), Vec::new(), url).unwrap();
  for _ in 0..2 {
    let transactions = testnet.transactions().await.unwrap();
    let answer = transactions.answer(bytes(SMART_ACCOUNT_ON_TESTNET)).await;
    assert_eq!(ledger_of(answer), u64::from(TESTNET_LEDGER));
  }
}
