#![allow(
  clippy::unwrap_used,
  clippy::indexing_slicing,
  clippy::arithmetic_side_effects
)]

#[allow(dead_code)] // the tests of the index need all of it
mod stored;

use axum::body::{Body, to_bytes};
use axum::extract::{Query, State};
use axum::http::Request;
use axum::http::header::{ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use jiff::{SignedDuration, Timestamp};
use serde_json::{Value, json};
use soroscan_indexer::api::routes;
use soroscan_indexer::figures::chain::Servers;
use soroscan_indexer::figures::members::{self, keep, mark, rate};
use soroscan_indexer::figures::model::{Amount, Figures, Held, Holdings, Owed, Part, Pool, Vault};
use soroscan_indexer::figures::named::Naming;
use soroscan_indexer::figures::prices::{Exchange, Keeper};
use soroscan_indexer::figures::record::Recorder;
use soroscan_indexer::figures::store::{hour_of, newest, save, since, told_in};
use soroscan_indexer::history::reader::{Lake, SingleLedgers};
use soroscan_indexer::icons::Icons;
use soroscan_indexer::remote::Rpc;
use soroscan_indexer::store::Store;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use stellar_strkey::Contract;
use stellar_xdr::{
  ContractCodeEntry, ContractCodeEntryExt, ContractDataEntry, ContractExecutable, ContractId,
  ExtensionPoint, Hash, Int128Parts, LedgerEntryData, LedgerKey, Limits, ReadXdr, ScAddress,
  ScContractInstance, ScMap, ScMapEntry, ScString, ScVal, ScVec, WriteXdr,
};
use stored::with_store;
use tokio::net::TcpListener;
use tokio::time::timeout;
use tower::ServiceExt;

const FIRST: [u8; 32] = [1; 32];
const SECOND: [u8; 32] = [2; 32];
const NOBODY: [u8; 32] = [3; 32];

fn name(contract: [u8; 32]) -> String {
  format!("{}", Contract(contract))
}

fn pool(contract: [u8; 32], taken_at: Timestamp, amount: i128) -> Figures {
  let held = Held {
    asset: name(NOBODY),
    amount: Amount::new(amount).unwrap(),
  };
  Figures {
    contract,
    taken_at,
    ledger: 66_000_000,
    from_ledger: false,
    is_proven: true,
    holdings: Holdings::Pool(Pool { tokens: vec![held] }),
  }
}

fn amounts(figures: &[Figures]) -> Vec<i128> {
  let amount = |figures: &Figures| {
    let Holdings::Pool(pool) = &figures.holdings else {
      panic!("{figures:?}");
    };
    pool.tokens[0].amount.get()
  };
  figures.iter().map(amount).collect()
}

fn at(text: &str) -> Timestamp {
  text.parse().unwrap()
}

#[tokio::test]
async fn an_hour_keeps_what_the_contract_told_first() {
  with_store(|store| async move {
    let pool_of = store.pool();
    let hour = at("2026-12-30T10:00:00Z");
    let read = |minute: i64, amount, from_ledger| Figures {
      from_ledger,
      ..pool(FIRST, hour + SignedDuration::from_mins(minute), amount)
    };
    for (figures, kept) in [
      (read(59, 1, true), 1),
      (read(30, 2, true), 2),
      (read(5, 3, false), 3),
      (read(45, 4, false), 3),
      (read(50, 5, true), 3),
    ] {
      save(pool_of, &figures).await.unwrap();
      let stored = newest(pool_of, &[FIRST]).await.unwrap();
      assert_eq!(amounts(&stored), [kept]);
      let told = told_in(pool_of, hour).await.unwrap();
      assert_eq!(told.contains(&FIRST), kept == 3);
    }
    assert_eq!(told_in(pool_of, hour).await.unwrap().len(), 1);
    let next = hour + SignedDuration::from_hours(1);
    assert!(told_in(pool_of, next).await.unwrap().is_empty());
  })
  .await;
}

#[tokio::test]
async fn the_newest_come_in_the_order_of_the_question() {
  with_store(|store| async move {
    let pool_of = store.pool();
    let time = at("2026-12-30T10:20:00Z");
    for figures in [
      pool(FIRST, time, 1),
      pool(FIRST, time + SignedDuration::from_hours(1), 2),
      pool(SECOND, time, 3),
    ] {
      save(pool_of, &figures).await.unwrap();
    }
    let found = newest(pool_of, &[SECOND, NOBODY, FIRST]).await.unwrap();
    assert_eq!(amounts(&found), [3, 2]);
  })
  .await;
}

#[tokio::test]
async fn a_week_has_hours_and_longer_times_have_days() {
  with_store(|store| async move {
    let pool_of = store.pool();
    let now = at("2026-12-31T12:30:00Z");
    // every five hours, newest first, over about 41 days
    let mut expected = Vec::new();
    for step in 0..200_i64 {
      let time = now - SignedDuration::from_hours(step * 5);
      save(pool_of, &pool(FIRST, time, i128::from(step)))
        .await
        .unwrap();
      expected.push((time, i128::from(step)));
    }
    save(pool_of, &pool(SECOND, now, 999)).await.unwrap();
    expected.reverse();
    for (days, hourly) in [(7, true), (30, false), (365, false)] {
      let start = now - SignedDuration::from_hours(i64::from(days) * 24);
      let inside = expected.iter().filter(|(time, _)| hour_of(*time) > start);
      let mut wanted: Vec<(Timestamp, i128)> = Vec::new();
      for (time, amount) in inside {
        let day = |time: Timestamp| time.as_second().div_euclid(86_400);
        if !hourly
          && wanted
            .last()
            .is_some_and(|(last, _)| day(*last) == day(*time))
        {
          wanted.pop();
        }
        wanted.push((*time, *amount));
      }
      let found = since(pool_of, FIRST, now, days, hourly).await.unwrap();
      let wanted: Vec<i128> = wanted.into_iter().map(|(_, amount)| amount).collect();
      assert_eq!(amounts(&found), wanted, "{days}");
    }
  })
  .await;
}

fn api(store: &Store) -> Router {
  let icons = Icons::new("https://horizon.stellar.org").unwrap();
  routes(store.pool().clone(), icons, None)
}

async fn ask(api: &Router, path: &str) -> (u16, [Option<String>; 2], Value) {
  let request = Request::get(path).body(Body::empty()).unwrap();
  let response = api.clone().oneshot(request).await.unwrap();
  let status = response.status().as_u16();
  let headers = [CACHE_CONTROL, ACCESS_CONTROL_ALLOW_ORIGIN].map(|name| {
    let value = response.headers().get(name);
    value.map(|value| value.to_str().unwrap().to_owned())
  });
  let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
  (status, headers, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn a_page_gets_the_figures_under_the_name_of_their_kind() {
  with_store(|store| async move {
    let now = Timestamp::now();
    let owed = Owed {
      amount: -4,
      ledger: 65_999_990,
      at: at("2026-12-30T10:00:00Z"),
    };
    let vault = Vault {
      asset: None,
      total: Amount::new(i128::MAX).unwrap(),
      shares: Amount::new(9).unwrap(),
      share_decimals: Some(13),
      strategy: Some(name(NOBODY)),
      parts: Vec::new(),
      idle: None,
      owed: Some(owed),
    };
    let figures = Figures {
      holdings: Holdings::Vault(vault),
      ..pool(FIRST, now, 0)
    };
    save(store.pool(), &figures).await.unwrap();
    save(store.pool(), &pool(SECOND, now, 5)).await.unwrap();
    let vault = json!({
      "contract": name(FIRST), "taken_at": now.to_string(), "ledger": 66_000_000, "kind": "vault",
      "vault": {
        "asset": null, "total": i128::MAX.to_string(), "shares": "9", "share_decimals": 13,
        "strategy": name(NOBODY), "parts": [], "idle": null,
        "owed_to_traders": "-4", "owed_ledger": 65_999_990, "owed_at": "2026-12-30T10:00:00Z",
      },
    });
    let pool = json!({
      "contract": name(SECOND), "taken_at": now.to_string(), "ledger": 66_000_000, "kind": "pool",
      "pool": {"tokens": [{"asset": name(NOBODY), "amount": "5"}]},
    });
    let api = api(&store);
    let path = format!(
      "/contracts/figures?contracts={},{},{}",
      name(SECOND),
      name(NOBODY),
      name(FIRST)
    );
    let (status, headers, mut body) = ask(&api, &path).await;
    let known = ["public, max-age=60", "*"].map(|value| Some(value.to_owned()));
    assert_eq!((status, headers), (200, known.clone()));
    // the database counts in millionths of a second
    for figures in body["figures"].as_array_mut().unwrap() {
      let time = at(figures["taken_at"].as_str().unwrap());
      assert!(now.duration_since(time) < SignedDuration::from_millis(1));
      figures["taken_at"] = json!(now.to_string());
    }
    assert_eq!(body, json!({"figures": [pool, vault]}));

    for query in ["", "?days=7", "?days=30", "?days=90", "?days=365"] {
      let path = format!("/contracts/{}/figures{query}", name(FIRST));
      let (status, headers, body) = ask(&api, &path).await;
      assert_eq!((status, headers), (200, known.clone()));
      assert_eq!(body["figures"][0]["vault"], vault["vault"]);
    }
    let (status, _, body) = ask(&api, &format!("/contracts/{}/figures", name(NOBODY))).await;
    assert_eq!((status, body), (200, json!({"figures": []})));
  })
  .await;
}

#[tokio::test]
async fn a_wrong_question_is_refused() {
  with_store(|store| async move {
    let api = api(&store);
    let first = name(FIRST);
    let many: Vec<String> = (0..101).map(|id| name([id; 32])).collect();
    for path in [
      "/contracts/figures".to_owned(),
      "/contracts/figures?contracts=".to_owned(),
      format!("/contracts/figures?contracts={first},x"),
      format!("/contracts/figures?contracts={first},{first}"),
      format!("/contracts/figures?contracts={}", many.join(",")),
      "/contracts/x/figures".to_owned(),
      format!("/contracts/{first}/figures?days=8"),
      format!("/contracts/{first}/figures?days=07"),
      "/contracts/value?days=30".to_owned(),
      format!("/contracts/value?contracts={first}&days=8"),
      format!("/contracts/value?contracts={first},x"),
      format!("/contracts/value?contracts={}", many.join(",")),
    ] {
      let (status, headers, body) = ask(&api, &path).await;
      assert_eq!((status, &headers[0]), (400, &None), "{path}");
      assert!(body["error"].is_string());
    }
  })
  .await;
}

const CODE: [u8; 32] = [9; 32];
const FACTORY: [u8; 32] = [7; 32];
const NAMED: [u8; 32] = [6; 32];

// a program that has nothing but the names of its functions
fn program(functions: &[&str]) -> Vec<u8> {
  let sized = |bytes: &[u8]| [&[u8::try_from(bytes.len()).unwrap()], bytes].concat();
  let mut exports = vec![u8::try_from(functions.len()).unwrap()];
  for function in functions {
    exports.extend(sized(function.as_bytes()));
    exports.extend([0, 0]);
  }
  [b"\0asm\x01\0\0\0\x07".as_slice(), &sized(&exports)].concat()
}

fn encoded(value: &impl WriteXdr) -> String {
  STANDARD.encode(value.to_xdr(Limits::none()).unwrap())
}

fn entry(key: &str) -> LedgerEntryData {
  let key = LedgerKey::from_xdr(STANDARD.decode(key).unwrap(), Limits::none()).unwrap();
  if let LedgerKey::ContractData(key) = key {
    let is_factory = key.contract == ScAddress::Contract(ContractId(Hash(FACTORY)));
    let code = if is_factory { FACTORY } else { CODE };
    return LedgerEntryData::ContractData(ContractDataEntry {
      ext: ExtensionPoint::V0,
      contract: key.contract,
      key: key.key,
      durability: key.durability,
      val: ScVal::ContractInstance(ScContractInstance {
        executable: ContractExecutable::Wasm(Hash(code)),
        storage: None,
      }),
    });
  }
  let LedgerKey::ContractCode(key) = key else {
    panic!("{key:?}");
  };
  let functions = if key.hash.0 == FACTORY {
    ["create_liquidity_pool", "query_pools"]
  } else {
    ["get_reserves", "get_tokens"]
  };
  LedgerEntryData::ContractCode(ContractCodeEntry {
    ext: ContractCodeEntryExt::V0,
    hash: key.hash,
    code: program(&functions).try_into().unwrap(),
  })
}

// one pool fails, the others answer, and the factory names one of them
async fn network(Json(question): Json<Value>) -> Json<Value> {
  let result = match question["method"].as_str().unwrap() {
    "getLatestLedger" => {
      let closed_at = Timestamp::now().as_second().to_string();
      json!({"sequence": 70, "closeTime": closed_at})
    }
    "getLedgerEntries" => {
      let keys = question["params"]["keys"].as_array().unwrap();
      let keys = keys.iter().map(|key| entry(key.as_str().unwrap()));
      let entries = keys.map(|entry| json!({"xdr": encoded(&entry), "lastModifiedLedgerSeq": 60}));
      json!({"latestLedger": 71, "entries": entries.collect::<Vec<_>>()})
    }
    _ => {
      let sent = question["params"]["transaction"].as_str().unwrap();
      let sent = STANDARD.decode(sent).unwrap();
      let has = |bytes: &[u8]| sent.windows(bytes.len()).any(|part| part == bytes);
      if has(&SECOND) {
        json!({"latestLedger": 72, "error": "trapped"})
      } else {
        let id = |id| ScVal::Address(ScAddress::Contract(ContractId(Hash(id))));
        let amount = |lo| ScVal::I128(Int128Parts { hi: 0, lo });
        let values = if has(b"query_pools") {
          vec![id(NAMED)]
        } else if has(b"get_tokens") {
          vec![id(NOBODY), id(FIRST)]
        } else {
          vec![amount(5), amount(6)]
        };
        let value = ScVal::Vec(Some(ScVec(values.try_into().unwrap())));
        json!({"latestLedger": 72, "results": [{"xdr": encoded(&value)}]})
      }
    }
  };
  Json(json!({"result": result}))
}

#[tokio::test]
async fn the_recorder_keeps_who_answers_and_nothing_for_who_does_not() {
  with_store(|store| async move {
    let named = [FIRST, SECOND, FACTORY].map(|id| {
      let source = "https://example.com";
      json!({"address": name(id), "name": "A pool", "kind": "protocol", "source": source})
    });
    let list = json!({"names": named, "reports": []});
    let app = Router::new()
      .route("/labels.json", get(|| async { Json(list) }))
      .route("/", post(network));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    let chain = Arc::new(Servers::new(vec![Rpc::new(&url).unwrap()]));
    let ledgers = SingleLedgers::new(Lake::Folder("no lake".into())).unwrap();
    let pool_of = store.pool().clone();
    let mut recorder = Recorder::new(pool_of, chain, ledgers, url.parse().unwrap()).unwrap();
    let ended = timeout(Duration::from_secs(9), recorder.keep_recording()).await;
    assert!(ended.is_err());
    let found = newest(store.pool(), &[FIRST, SECOND, FACTORY, NAMED])
      .await
      .unwrap();
    assert_eq!(amounts(&found), [5, 5]);
    assert_eq!(found[1].contract, NAMED);
    assert_eq!((found[0].contract, found[0].ledger), (FIRST, 72));
    assert!(!found[0].from_ledger);
  })
  .await;
}

const STRANGE: [u8; 32] = [4; 32];

// one token is the own one of the network, the other says so itself
async fn tokens(Json(question): Json<Value>) -> Json<Value> {
  let metadata = ScVal::Map(Some(ScMap(
    vec![ScMapEntry {
      key: ScVal::Symbol("name".try_into().unwrap()),
      val: ScVal::String(ScString("native".try_into().unwrap())),
    }]
    .try_into()
    .unwrap(),
  )));
  let storage = ScMap(
    vec![ScMapEntry {
      key: ScVal::Symbol("METADATA".try_into().unwrap()),
      val: metadata,
    }]
    .try_into()
    .unwrap(),
  );
  let keys = question["params"]["keys"].as_array().unwrap();
  let entries = keys.iter().map(|key| {
    let mut entry = entry(key.as_str().unwrap());
    if let LedgerEntryData::ContractData(data) = &mut entry {
      let is_own = data.contract == ScAddress::Contract(ContractId(Hash(NOBODY)));
      let executable = if is_own {
        ContractExecutable::StellarAsset
      } else {
        ContractExecutable::Wasm(Hash(CODE))
      };
      data.val = ScVal::ContractInstance(ScContractInstance {
        executable,
        storage: Some(storage.clone()),
      });
    }
    json!({"xdr": encoded(&entry), "lastModifiedLedgerSeq": 60})
  });
  let entries: Vec<Value> = entries.collect();
  Json(json!({"result": {"latestLedger": 71, "entries": entries}}))
}

// twice as much is paid today as on every day before
async fn trades(Query(query): Query<HashMap<String, String>>) -> Json<Value> {
  assert_eq!(query["base_asset_type"], "native");
  assert_eq!(query["counter_asset_code"], "USDC");
  let end: i64 = query["end_time"].parse().unwrap();
  let last_hour = end - 3_600_000;
  let is_today = last_hour / 86_400_000 == Timestamp::now().as_millisecond() / 86_400_000;
  let paid = if is_today { "2000.0" } else { "1000.0" };
  let records = (0..24).rev().map(|ago| {
    json!({
      "timestamp": (last_hour - ago * 3_600_000).to_string(), "base_volume": "10000.0",
      "counter_volume": paid, "close_r": {"n": "1", "d": "1"},
    })
  });
  Json(json!({"_embedded": {"records": records.collect::<Vec<_>>()}}))
}

#[tokio::test]
async fn each_day_is_worth_what_its_tokens_cost_then() {
  with_store(|store| async move {
    let now = Timestamp::now();
    let yesterday = now - SignedDuration::from_hours(24);
    for time in [yesterday, now] {
      let mut figures = pool(FIRST, time, 50_000_000);
      if let Holdings::Pool(pool) = &mut figures.holdings {
        let amount = Amount::new(7).unwrap();
        let asset = name(STRANGE);
        pool.tokens.push(Held { asset, amount });
      }
      save(store.pool(), &figures).await.unwrap();
    }
    // too long ago for the newest value
    let old = now - SignedDuration::from_hours(49);
    save(store.pool(), &pool(SECOND, old, 1)).await.unwrap();

    let named = json!({
      "address": name(FIRST), "name": "A pool", "kind": "protocol", "source": "https://example.com",
    });
    let list = json!({"names": [named], "reports": []});
    let app = Router::new()
      .route("/labels.json", get(|| async { Json(list) }))
      .route("/trade_aggregations", get(trades))
      .route("/", post(tokens));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    let chain = Arc::new(Servers::new(vec![Rpc::new(&url).unwrap()]));
    let exchange = Exchange::new(url.parse().unwrap()).unwrap();
    let list = url.parse().unwrap();
    let mut keeper = Keeper::new(store.pool().clone(), chain, exchange, list).unwrap();
    let ended = timeout(Duration::from_secs(10), keeper.keep_up()).await;
    assert!(ended.is_err());

    let api = api(&store);
    let worth = |value: &Value, usd: &str| {
      let part = json!({
        "contract": name(FIRST), "asset": name(NOBODY), "amount": "50000000", "usd": usd,
      });
      assert_eq!(value["parts"], json!([part]));
      let strange = json!([{"contract": name(FIRST), "asset": name(STRANGE), "unasked": true}]);
      assert_eq!(value["unpriced"], strange);
    };
    let (status, _, body) = ask(&api, "/contracts/value").await;
    assert_eq!((status, body["values"].as_array().unwrap().len()), (200, 1));
    worth(&body["values"][0], "1");
    let path = format!("/contracts/value?contracts={}&days=7", name(FIRST));
    let (status, _, body) = ask(&api, &path).await;
    assert_eq!((status, body["values"].as_array().unwrap().len()), (200, 2));
    worth(&body["values"][0], "0.5");
    worth(&body["values"][1], "1");
    let path = format!("/contracts/value?contracts={}", name(NOBODY));
    let (status, _, body) = ask(&api, &path).await;
    assert_eq!((status, body), (200, json!({"values": []})));
  })
  .await;
}

#[tokio::test]
async fn whoever_is_asked_for_brings_what_it_names() {
  with_store(|store| async move {
    let (small, large) = ([10; 32], [11; 32]);
    let pools = store.pool();
    keep(pools, FACTORY, Naming::Pairs, &[small, large, large])
      .await
      .unwrap();
    // the first one that names a contract keeps it
    keep(pools, SECOND, Naming::Pools, &[large]).await.unwrap();
    for worth in [Some(500), Some(20)] {
      rate(pools, &BTreeMap::from([(large, worth), (FIRST, Some(9))]))
        .await
        .unwrap();
    }
    let all: Vec<_> = members::all(pools).await.unwrap();
    let all: Vec<_> = all
      .iter()
      .map(|one| (one.contract, one.named_by, one.most))
      .collect();
    assert_eq!(all, [(large, FACTORY, 500), (small, FACTORY, 0)]);
    mark(pools, &[large, FIRST]).await.unwrap();
    let all = members::all(pools).await.unwrap();
    assert_eq!(
      all.iter().map(|one| one.is_listed).collect::<Vec<_>>(),
      [true, false]
    );
    mark(pools, &[]).await.unwrap();
    assert!(!members::all(pools).await.unwrap()[0].is_listed);
    let one = members::of(pools, &[FACTORY], 1).await.unwrap();
    assert_eq!(one.keys().collect::<Vec<_>>(), [&large]);

    let now = Timestamp::now();
    for contract in [FIRST, small, large] {
      save(pools, &pool(contract, now, 0)).await.unwrap();
    }
    let api = api(&store);
    let path = |what: &str, asked: &str| format!("/contracts/{what}?contracts={asked}");
    let asked = format!("{},{}", name(FACTORY), name(FIRST));
    let (_, _, body) = ask(&api, &path("figures", &asked)).await;
    let told = |key: &str| {
      let figures = body["figures"].as_array().unwrap().iter();
      figures
        .map(|figures| figures[key].clone())
        .collect::<Vec<Value>>()
    };
    assert_eq!(told("contract"), [name(FIRST), name(large), name(small)]);
    assert_eq!(
      told("of"),
      [Value::Null, json!(name(FACTORY)), json!(name(FACTORY))]
    );
    assert_eq!(told("open"), [Value::Null, json!(true), json!(true)]);

    // it is empty and was read, which is not the same as unknown
    let empty = json!({
      "contract": name(large), "of": name(FACTORY), "open": true, "asset": name(NOBODY),
      "amount": "0", "usd": "0",
    });
    for days in ["", "&days=30"] {
      let (_, _, body) = ask(&api, &(path("value", &name(FACTORY)) + days)).await;
      assert_eq!(body["values"][0]["parts"][0], empty);
      assert_eq!(body["values"][0]["parts"].as_array().unwrap().len(), 2);
    }
    let (_, _, body) = ask(&api, "/contracts/value").await;
    assert_eq!(body["values"][0]["parts"].as_array().unwrap().len(), 3);
    let (_, _, body) = ask(&api, &format!("/contracts/{}/figures", name(small))).await;
    assert_eq!(body["figures"][0]["of"], json!(name(FACTORY)));
  })
  .await;
}

type Code = [u8; 32];

/// Contracts that answer what a test wants, by their address.
#[derive(Clone, Default)]
struct World {
  /// The code, and hashes that the contract keeps.
  contracts: BTreeMap<[u8; 32], (Code, Vec<Code>)>,
  functions: BTreeMap<Code, Vec<&'static str>>,
  answers: Vec<([u8; 32], &'static str, ScVal)>,
  /// For these the server fails.
  silent: Vec<[u8; 32]>,
  /// Written again after each answer.
  restless: Option<[u8; 32]>,
  asked: Arc<Mutex<Vec<[u8; 32]>>>,
}

fn id(id: [u8; 32]) -> ScVal {
  ScVal::Address(ScAddress::Contract(ContractId(Hash(id))))
}

fn amount(lo: u64) -> ScVal {
  ScVal::I128(Int128Parts { hi: 0, lo })
}

impl World {
  fn entry(&self, key: &str) -> Option<LedgerEntryData> {
    let mut entry = entry(key);
    if let LedgerEntryData::ContractCode(code) = &mut entry {
      code.code = program(self.functions.get(&code.hash.0)?)
        .try_into()
        .unwrap();
    }
    if let LedgerEntryData::ContractData(data) = &mut entry {
      let ScAddress::Contract(id) = &data.contract else {
        return None;
      };
      let (code, hashes) = self.contracts.get(&id.0.0)?;
      let hashes = hashes.iter().map(|hash| ScMapEntry {
        key: ScVal::Void,
        val: ScVal::Bytes(hash.to_vec().try_into().unwrap()),
      });
      data.val = ScVal::ContractInstance(ScContractInstance {
        executable: ContractExecutable::Wasm(Hash(*code)),
        storage: Some(ScMap(hashes.collect::<Vec<_>>().try_into().unwrap())),
      });
    }
    Some(entry)
  }

  async fn answer(State(world): State<Self>, Json(question): Json<Value>) -> Json<Value> {
    let params = &question["params"];
    let result = match question["method"].as_str().unwrap() {
      "getLatestLedger" => {
        let closed_at = Timestamp::now().as_second().to_string();
        json!({"sequence": 70, "closeTime": closed_at})
      }
      "getLedgerEntries" => {
        let keys = params["keys"].as_array().unwrap();
        let entries = keys
          .iter()
          .filter_map(|key| world.entry(key.as_str().unwrap()));
        let entries = entries.map(|entry| {
          let restless = world
            .restless
            .map(|id| ScAddress::Contract(ContractId(Hash(id))));
          let is_restless = matches!(&entry, LedgerEntryData::ContractData(data)
            if Some(&data.contract) == restless.as_ref());
          let since = if is_restless { 80 } else { 60 };
          json!({"xdr": encoded(&entry), "lastModifiedLedgerSeq": since})
        });
        json!({"latestLedger": 71, "entries": entries.collect::<Vec<_>>()})
      }
      _ => {
        let sent = STANDARD
          .decode(params["transaction"].as_str().unwrap())
          .unwrap();
        let has = |bytes: &[u8]| sent.windows(bytes.len()).any(|part| part == bytes);
        // with its length, as one name can be a part of another
        let calls = |function: &str| {
          let length = u32::try_from(function.len()).unwrap().to_be_bytes();
          has(&[&length[..], function.as_bytes()].concat())
        };
        let contract = *world.contracts.keys().find(|id| has(*id)).unwrap();
        world.asked.lock().unwrap().push(contract);
        if world.silent.contains(&contract) {
          return Json(json!({"error": {"message": "busy"}}));
        }
        let mut answers = world.answers.iter();
        match answers.find(|(of, function, _)| *of == contract && calls(function)) {
          Some((_, _, value)) => json!({"latestLedger": 72, "results": [{"xdr": encoded(value)}]}),
          None => json!({"latestLedger": 72, "error": "trapped"}),
        }
      }
    };
    Json(json!({"result": result}))
  }

  /// A recorder for this world with these contracts in its list.
  async fn recorder(&self, store: &Store, listed: &[[u8; 32]]) -> Recorder {
    let named = listed.iter().map(|id| {
      let source = "https://example.com";
      json!({"address": name(*id), "name": "A pool", "kind": "protocol", "source": source})
    });
    let list = json!({"names": named.collect::<Vec<_>>(), "reports": []});
    let app = Router::new()
      .route("/labels.json", get(|| async { Json(list) }))
      .route("/", post(Self::answer))
      .with_state(self.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    let servers = vec![Rpc::new(&url).unwrap()];
    let chain = Servers::with_pause(servers, Duration::from_millis(1));
    let ledgers = SingleLedgers::new(Lake::Folder("no lake".into())).unwrap();
    let pool_of = store.pool().clone();
    Recorder::new(pool_of, Arc::new(chain), ledgers, url.parse().unwrap()).unwrap()
  }

  fn vault(&mut self, contract: [u8; 32], code: [u8; 32], total: u64) {
    self.contracts.insert(contract, (code, Vec::new()));
    self
      .functions
      .insert(code, vec!["asset", "total_assets", "total_supply"]);
    for (function, value) in [
      ("asset", id(NOBODY)),
      ("total_assets", amount(total)),
      ("total_supply", amount(total)),
    ] {
      self.answers.push((contract, function, value));
    }
  }

  fn asked(&self, contract: [u8; 32]) -> usize {
    let asked = self.asked.lock().unwrap();
    asked.iter().filter(|id| **id == contract).count()
  }
}

const INSTALLED: [u8; 32] = [20; 32];
const FOREIGN: [u8; 32] = [21; 32];

#[tokio::test]
async fn a_vault_that_runs_its_own_code_is_kept_as_unproven() {
  with_store(|store| async move {
    let (honest, rich) = ([10; 32], [11; 32]);
    let mut world = World::default();
    world.contracts.insert(FACTORY, (FACTORY, vec![INSTALLED]));
    world
      .functions
      .insert(FACTORY, vec!["get_vault_by_index", "total_vaults"]);
    world.answers.push((FACTORY, "total_vaults", ScVal::U32(1)));
    world
      .answers
      .push((FACTORY, "get_vault_by_index", id(honest)));
    world.vault(honest, INSTALLED, 5_000_000);
    world.vault(rich, FOREIGN, u64::MAX);
    // the same code proves nothing when another contract of the list runs it
    world.vault(FIRST, FOREIGN, 7);
    let pools = store.pool();
    keep(pools, FACTORY, Naming::Vaults, &[rich]).await.unwrap();
    rate(pools, &BTreeMap::from([(rich, Some(900))]))
      .await
      .unwrap();
    world.answers[0].2 = ScVal::U32(2);
    let mut recorder = world.recorder(&store, &[FACTORY, FIRST]).await;
    recorder.round().await.unwrap();

    let found = newest(pools, &[honest, rich, FIRST]).await.unwrap();
    let proven: Vec<bool> = found.iter().map(|figures| figures.is_proven).collect();
    assert_eq!(proven, [true, false, true]);
    let all = members::all(pools).await.unwrap();
    assert!(all.iter().all(|member| member.most == 0), "{all:?}");
    let api = api(&store);
    let (_, _, body) = ask(
      &api,
      &format!("/contracts/figures?contracts={}", name(rich)),
    )
    .await;
    assert_eq!(body["figures"][0]["unproven"], json!(true));
    let (_, _, body) = ask(&api, &format!("/contracts/value?contracts={}", name(rich))).await;
    assert_eq!(body["values"][0]["parts"], json!([]));
    let told = &body["values"][0]["unpriced"][0];
    assert_eq!(told["amount"], json!(u64::MAX.to_string()));
  })
  .await;
}

#[tokio::test]
async fn an_answer_from_before_its_code_proves_nothing() {
  with_store(|store| async move {
    let (steady, restless) = ([10; 32], [11; 32]);
    let mut world = World::default();
    world.contracts.insert(FACTORY, (FACTORY, vec![INSTALLED]));
    world
      .functions
      .insert(FACTORY, vec!["get_vault_by_index", "total_vaults"]);
    world.answers.push((FACTORY, "total_vaults", ScVal::U32(0)));
    world.vault(steady, INSTALLED, 5);
    world.vault(restless, INSTALLED, 5);
    world.restless = Some(restless);
    let pools = store.pool();
    keep(pools, FACTORY, Naming::Vaults, &[steady, restless])
      .await
      .unwrap();
    let mut recorder = world.recorder(&store, &[FACTORY]).await;
    recorder.round().await.unwrap();
    let found = newest(pools, &[steady, restless]).await.unwrap();
    let found: Vec<[u8; 32]> = found.iter().map(|figures| figures.contract).collect();
    assert_eq!(found, [steady]);
  })
  .await;
}

#[tokio::test]
async fn contracts_without_an_answer_do_not_stop_the_others() {
  with_store(|store| async move {
    let mut world = World::default();
    let silent = [[1; 32], [2; 32], [3; 32]];
    for contract in silent {
      world.vault(contract, INSTALLED, 5);
    }
    let (trapped, last) = ([4; 32], [5; 32]);
    world.vault(last, INSTALLED, 5);
    world.contracts.insert(trapped, (INSTALLED, Vec::new()));
    world.silent = silent.to_vec();
    let listed = [&silent[..], &[trapped, last]].concat();
    let mut recorder = world.recorder(&store, &listed).await;
    recorder.round().await.unwrap();
    let found = newest(store.pool(), &listed).await.unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].contract, last);

    // neither those nor one that fails by itself are asked twice in an hour
    let before = [silent[0], trapped].map(|contract| world.asked(contract));
    assert!(before.iter().all(|asked| *asked > 0));
    recorder.round().await.unwrap();
    assert_eq!(
      [silent[0], trapped].map(|contract| world.asked(contract)),
      before
    );
  })
  .await;
}

#[tokio::test]
async fn money_is_inside_only_what_still_counts() {
  with_store(|store| async move {
    let now = Timestamp::now();
    let vault = |contract: [u8; 32], place: [u8; 32]| Figures {
      holdings: Holdings::Vault(Vault {
        asset: Some(name(NOBODY)),
        total: Amount::new(9).unwrap(),
        shares: Amount::new(9).unwrap(),
        share_decimals: None,
        strategy: None,
        parts: vec![Part {
          contract: name(place),
          name: String::new(),
          amount: Amount::new(9).unwrap(),
          paused: false,
          lent_to: None,
          is_known: true,
        }],
        idle: Some(Amount::new(0).unwrap()),
        owed: None,
      }),
      ..pool(contract, now, 0)
    };
    let (fresh, old) = ([12; 32], [13; 32]);
    for figures in [
      vault(FIRST, fresh),
      vault(SECOND, old),
      pool(fresh, now, 9),
      pool(old, now - SignedDuration::from_hours(49), 9),
    ] {
      save(store.pool(), &figures).await.unwrap();
    }
    let sql = "INSERT INTO token_prices (token, day, taken_at, paid, bought)
      VALUES ($1, (now() AT TIME ZONE 'UTC')::date, now(), 1, 1)";
    let client = store.pool().get().await.unwrap();
    client.execute(sql, &[&NOBODY.as_slice()]).await.unwrap();
    let path = format!(
      "/contracts/value?contracts={},{}",
      name(FIRST),
      name(SECOND)
    );
    let (_, _, body) = ask(&api(&store), &path).await;
    let parts = body["values"][0]["parts"].as_array().unwrap().iter();
    let inside: Vec<Value> = parts
      .filter(|part| part["amount"] == "9")
      .map(|part| part["inside"].clone())
      .collect();
    assert_eq!(inside, [json!(name(fresh)), Value::Null]);
  })
  .await;
}

#[tokio::test]
async fn an_answer_tells_what_it_has_no_room_for() {
  with_store(|store| async move {
    let pools = store.pool();
    let many: Vec<[u8; 32]> = (30..140).map(|id| [id; 32]).collect();
    keep(pools, FACTORY, Naming::Pairs, &many).await.unwrap();
    let worth = many.iter().zip(1..);
    let worth = worth.map(|(contract, worth)| (*contract, Some(worth)));
    rate(pools, &worth.collect()).await.unwrap();
    let api = api(&store);
    let path = format!("/contracts/value?contracts={}", name(FACTORY));
    let (_, _, body) = ask(&api, &path).await;
    assert_eq!(body, json!({"values": []}));
    // the ten smallest held one to ten dollars
    let (_, _, body) = ask(&api, &(path + "&days=30")).await;
    assert_eq!(body["left_out"], json!({"contracts": 10, "most_usd": "55"}));
  })
  .await;
}

#[tokio::test]
async fn a_slow_answer_is_given_up() {
  with_store(|store| async move {
    let mut client = store.pool().get().await.unwrap();
    let blocker = client.transaction().await.unwrap();
    blocker
      .batch_execute("LOCK TABLE contract_figures IN ACCESS EXCLUSIVE MODE")
      .await
      .unwrap();
    let path = format!("/contracts/{}/figures", name(FIRST));
    let api = api(&store);
    let answer = timeout(Duration::from_secs(40), ask(&api, &path)).await;
    assert_eq!(answer.unwrap().0, 500);
  })
  .await;
}
