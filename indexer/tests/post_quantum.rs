#![allow(clippy::arithmetic_side_effects)]

use std::collections::BTreeMap;

use axum::body::{Body, to_bytes};
use axum::http::Request;
use jiff::{SignedDuration, Timestamp};
use serde_json::{Value, json};
use soroscan_indexer::api::routes;
use soroscan_indexer::args::hex;
use soroscan_indexer::icons::Icons;
use soroscan_indexer::lake::{decode, object_key};
use soroscan_indexer::post_quantum::find::Found;
use soroscan_indexer::post_quantum::report::report;
use soroscan_indexer::post_quantum::store::{last_ledger, save};
use soroscan_indexer::store::Store;
use soroscan_indexer::transaction::code::Check;
use stellar_xdr::{LedgerCloseMeta, LedgerEntryChange, LedgerEntryData, ScVal, TransactionMeta};
use tower::ServiceExt;

#[allow(dead_code)] // other tests need more of it
mod stored;
use stored::with_store;

// the program appears in the first, and one that runs it signs in the second
const UPLOADED: u32 = 66_225_516;
const SIGNED: u32 = 66_225_521;
const PROGRAM: &str = "8de5239249e5";
const TRANSACTION: &str = "2e8b8b63c8";

fn ledger(sequence: u32) -> LedgerCloseMeta {
  let root = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/");
  let compressed = std::fs::read(format!("{root}{}", object_key(sequence))).unwrap();
  decode(sequence, &compressed).unwrap()
}

fn found(sequence: u32) -> Found {
  Found::read(sequence, &ledger(sequence)).unwrap()
}

fn empty(sequence: u32) -> Found {
  Found {
    sequence,
    codes: BTreeMap::new(),
    runs: BTreeMap::new(),
    given: Vec::new(),
    closed_at: Timestamp::from_second(1_798_000_000).unwrap()
      + SignedDuration::from_secs(i64::from(sequence) * 5),
    ..found(UPLOADED)
  }
}

async fn ask(store: &Store) -> (u16, Value) {
  let icons = Icons::new("https://horizon.stellar.org").unwrap();
  let request = Request::get("/post-quantum").body(Body::empty()).unwrap();
  let routes = routes(store.pool().clone(), icons, None);
  let response = routes.oneshot(request).await.unwrap();
  let status = response.status().as_u16();
  let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
  (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn an_account_that_signed_is_listed_with_its_contract_and_transaction() {
  let (uploaded, signed) = (found(UPLOADED), found(SIGNED));
  let (program, checks) = uploaded.codes.first_key_value().unwrap();
  assert!(hex(program).starts_with(PROGRAM));
  let names: Vec<&str> = checks.iter().map(|check| check.name()).collect();
  assert_eq!(names, ["ml_dsa_87"]);

  with_store(|store| async move {
    assert_eq!(ask(&store).await.0, 503);
    let mut ledgers = vec![uploaded];
    ledgers.extend((UPLOADED + 1..SIGNED).map(empty));
    let signer = signed.given.first().unwrap().account;
    let code = ledgers.first().unwrap().codes.keys().next().copied();
    let since = ledgers.last().unwrap().closed_at;
    ledgers.last_mut().unwrap().runs.insert(signer, code);
    ledgers.push(signed);
    let open = save(store.pool(), UPLOADED, &ledgers).await.unwrap();
    assert_eq!(open, []);

    let (status, body) = ask(&store).await;
    assert_eq!((status, &body["last_ledger"]), (200, &json!(SIGNED)));
    let account = &body["accounts"][0]["account"];
    let hash = body["signatures"][0]["transaction_hash"].as_str().unwrap();
    assert!(hash.starts_with(TRANSACTION));
    let closed_at = json!(ledgers.last().unwrap().closed_at);
    assert_eq!(
      body["totals"],
      json!({"accounts": 1, "signatures": 1, "contracts": 1, "programs": 1})
    );
    assert_eq!(
      body["accounts"],
      json!([{
        "account": account, "types": ["ml_dsa_87"], "signatures": 1, "last_signed_at": closed_at,
      }])
    );
    assert_eq!(
      body["signatures"],
      json!([{
        "transaction_hash": hash, "closed_at": closed_at, "account": account,
        "contract": account, "function": "set_key", "type": "ml_dsa_87",
      }])
    );
    assert_eq!(
      body["contracts"],
      json!([{
        "contract": account, "program": hex(&code.unwrap()), "types": ["ml_dsa_87"], "since": since,
      }])
    );
  })
  .await;
}

fn change_all(ledger: &mut LedgerCloseMeta, change: impl Fn(&mut Vec<LedgerEntryChange>)) {
  let LedgerCloseMeta::V2(ledger) = ledger else {
    panic!("another shape");
  };
  for transaction in ledger.tx_processing.iter_mut() {
    let TransactionMeta::V4(meta) = &mut transaction.tx_apply_processing else {
      panic!("another shape");
    };
    for operation in meta.operations.iter_mut() {
      let mut changes = operation.changes.0.to_vec();
      change(&mut changes);
      operation.changes.0 = changes.try_into().unwrap();
    }
  }
}

#[test]
fn a_signature_that_the_network_left_aside_does_not_count() {
  let is_nonce = |change: &LedgerEntryChange| {
    matches!(change, LedgerEntryChange::Created(entry)
      if matches!(&entry.data, LedgerEntryData::ContractData(data)
        if matches!(data.key, ScVal::LedgerKeyNonce(_))))
  };
  let mut ledger = ledger(SIGNED);
  assert_eq!(Found::read(SIGNED, &ledger).unwrap().given.len(), 1);
  change_all(&mut ledger, |changes| {
    changes.retain(|change| !is_nonce(change))
  });
  assert_eq!(Found::read(SIGNED, &ledger).unwrap().given, []);
}

#[test]
fn a_program_that_cannot_be_read_is_an_error() {
  let mut ledger = ledger(UPLOADED);
  change_all(&mut ledger, |changes| {
    for change in changes {
      if let LedgerEntryChange::Created(entry) = change
        && let LedgerEntryData::ContractCode(code) = &mut entry.data
      {
        code.code = code.code.as_slice()[..100].to_vec().try_into().unwrap();
      }
    }
  });
  assert!(Found::read(UPLOADED, &ledger).is_err());
}

#[tokio::test]
async fn a_signature_that_fits_no_known_check_is_told_and_not_stored() {
  let mut signed = found(SIGNED);
  let mut codes = found(UPLOADED).codes;
  for checks in codes.values_mut() {
    *checks = checks.iter().map(|_| Check::MlDsa65).collect();
  }
  signed.codes = codes;
  // 4,627 bytes are what another security level would give
  with_store(|store| async move {
    let given = signed.given.clone();
    let open = save(store.pool(), SIGNED, &[signed]).await.unwrap();
    assert_eq!(open, given);
    let report = report(store.pool()).await.unwrap().unwrap();
    assert_eq!(report.signatures, []);
  })
  .await;
}

#[tokio::test]
async fn ledgers_are_stored_once_and_without_a_gap() {
  with_store(|store| async move {
    let pool = store.pool();
    save(pool, 10, &[empty(10), empty(11)]).await.unwrap();
    for wrong in [10, 11, 13] {
      assert!(save(pool, 10, &[empty(wrong)]).await.is_err());
    }
    let client = pool.get().await.unwrap();
    assert_eq!(last_ledger(&client).await.unwrap(), Some(11));
  })
  .await;
}

// together or one by one, ledgers have to leave the same behind
#[tokio::test]
async fn a_contract_counts_from_when_it_took_up_its_code() {
  let codes = found(UPLOADED).codes;
  let program = codes.keys().next().copied();
  let run = |sequence, runs: &[(u8, Option<[u8; 32]>)]| Found {
    runs: runs.iter().map(|(id, code)| ([*id; 32], *code)).collect(),
    ..empty(sequence)
  };
  let mut ledgers = vec![
    run(10, &[(1, program), (2, program), (3, Some([9; 32]))]),
    run(11, &[(1, program), (2, Some([9; 32])), (3, program)]),
    run(12, &[(1, program), (3, program), (4, None)]),
  ];
  ledgers.first_mut().unwrap().codes = codes;
  let expected = [(3, 11), (1, 10)].map(|(id, sequence)| {
    let address = format!("{}", stellar_strkey::Contract([id; 32]));
    (address, empty(sequence).closed_at)
  });
  for size in [1, 2, 3] {
    let (ledgers, expected) = (&ledgers, &expected);
    with_store(|store| async move {
      for piece in ledgers.chunks(size) {
        save(store.pool(), 10, piece).await.unwrap();
      }
      let report = report(store.pool()).await.unwrap().unwrap();
      let found = report.contracts.into_iter();
      let found: Vec<_> = found.map(|one| (one.contract, one.since)).collect();
      assert_eq!(found, *expected, "{size} at once");
    })
    .await;
  }
}
