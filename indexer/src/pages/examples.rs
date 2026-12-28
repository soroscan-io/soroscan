//! What the pages are tried with. The list and the cases are those that the app
//! is tried with too.

use std::sync::Arc;

use jiff::Timestamp;
use reqwest::Url;
use serde_json::Value;

use super::address::Asked;
use super::index::{Numbers, Use};
use super::list::List;
use super::texts;
use crate::activity::{Activity, Called};
use crate::post_quantum::report::{Account, Report, Totals};

pub const EXCHANGE: &str = "GASTAO2GKFOGO4T5RCJZ5KNUX7FNLYHL6YAQYFZCFU4EGTSZMRXXUDB4";
pub const SCAM: &str = "GABQ4GJEF45EKUC3MZYXZB4STWULHPWJ2TP6V5IABMLCCLBXIJGVROAT";
pub const OLD_DESK: &str = "GAIUM65Q4UNE7BFZ5YRVRDOC64WGDFWLAA2WVH6UBE7HHKG5CJDXYQ6D";
pub const NOBODY: &str = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
pub const ROUTER: &str = "CCM2JL52YXINXZXR7QDREHJIGM7ESVC7NJ2YBC4WUGWLPQWN3DR65MAC";
pub const OLD_POOL: &str = "CC7MTVG75L2QACYWEEWDOQSNLBRW46MER6NKLMF3Y3I5ZZ7S7UEBGE7B";
pub const UNSAFE: &str = "CDR656IEB4NCKMB3IZIVYZ3SPWEJHHVJWS74VVPA5P3ACDAXEIWTQD4A";
pub const UNKNOWN: &str = "CBJF22DTP2EZJH5KWXAMXVXB5T3QEDIYEMXDSRCPLJSXA64GSGOKP3RO";
pub const HASH: &str = "a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4";

pub fn at(text: &str) -> Timestamp {
  text.parse().unwrap()
}

pub fn used(calls: u64, function: &str, since: Option<&str>) -> Use {
  Use {
    calls,
    function: Some(function.to_owned()).filter(|name| !name.is_empty()),
    since: since.map(at),
    until: at("2026-12-28T00:00:00Z"),
  }
}

pub fn numbers() -> Numbers {
  let mut numbers = Numbers::default();
  for (address, calls, function, since) in [
    (ROUTER, 1_234_567, "swap", "2024-03-05T10:00:00Z"),
    (OLD_POOL, 3, "<b>exit</b>", "2024-02-20T18:00:00Z"),
    (UNSAFE, 1, "steal", "2025-01-01T00:00:00Z"),
  ] {
    let used = used(calls, function, Some(since));
    numbers.uses.insert(address.to_owned(), used);
  }
  let called = |contract: &str, calls, function: &str| Called {
    contract: contract.to_owned(),
    function: function.to_owned(),
    calls,
    calls_before: None,
    first_called_at: None,
    steps: Vec::new(),
  };
  numbers.day = Some(Arc::new(Activity {
    from: at("2026-12-27T02:00:00Z"),
    to: at("2026-12-28T02:00:00Z"),
    step_seconds: 3600,
    calls: 86_020,
    calls_before: None,
    contracts: 1204,
    new_contracts: 0,
    steps: Vec::new(),
    busiest: vec![
      called(ROUTER, 9000, "swap"),
      called(UNKNOWN, 80, "<script>\u{202e}"),
      called(UNSAFE, 1, ""),
    ],
    rising: Vec::new(),
    new: Vec::new(),
    falling: Vec::new(),
  }));
  let signed = |account: &str, signatures, last: &str| Account {
    account: account.to_owned(),
    types: vec!["ml_dsa_65".to_owned()],
    signatures,
    last_signed_at: at(last),
  };
  numbers.post_quantum = Some(Arc::new(Report {
    last_ledger: 66_221_000,
    totals: Totals {
      accounts: 2,
      signatures: 1205,
      contracts: 1,
      programs: 1,
    },
    accounts: vec![
      signed(UNKNOWN, 1204, "2026-12-27T02:00:00Z"),
      signed(UNSAFE, 1, "2026-12-26T02:00:00Z"),
    ],
    signatures: Vec::new(),
    contracts: Vec::new(),
  }));
  numbers
}

pub fn cases() -> Value {
  let cases = include_str!("../../../frontend/src/lib/page-texts.cases.json");
  serde_json::from_str(cases).unwrap()
}

pub fn list() -> List {
  let base = Url::parse("https://list.example").unwrap();
  List::read(cases()["list"].to_string().as_bytes(), &base).unwrap()
}

// a browser writes a path in its own way before it asks for it
pub fn asked(path: &str, list: &List) -> Asked {
  let url = Url::parse("https://soroscan.io").unwrap();
  let url = url.join(path).unwrap();
  let asked = Asked::read(url.host_str().unwrap(), url.path(), url.query());
  Asked {
    place: texts::settled(asked.place, list),
    ..asked
  }
}
