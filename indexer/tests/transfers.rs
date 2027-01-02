//! Compares the transfers of real ledgers with the lines of another program,
//! which reads them from the events alone and shares no code with this one.

#![allow(clippy::unwrap_used, clippy::panic, clippy::arithmetic_side_effects)]

use std::collections::BTreeSet;
use std::path::Path;

use soroscan_indexer::lake::{decode, object_key};
use soroscan_indexer::transfers::command::line;
use soroscan_indexer::transfers::extract::LedgerTransfers;
use stellar_xdr::{LedgerCloseMeta, OperationMetaV2, TransactionMeta, TransactionMetaV3, VecM};

const LEDGERS: [u32; 4] = [66_132_010, 66_181_786, 66_225_516, 66_225_521];

fn meta(sequence: u32) -> LedgerCloseMeta {
  let lake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
  let compressed = std::fs::read(lake.join(object_key(sequence))).unwrap();
  decode(sequence, &compressed).unwrap()
}

fn read(sequence: u32, meta: &LedgerCloseMeta) -> Vec<String> {
  let ledger = LedgerTransfers::read(sequence, meta).unwrap();
  let lines = ledger.transfers.iter().map(|it| line(it).unwrap());
  lines.collect()
}

#[test]
fn real_ledgers_have_the_transfers_that_another_program_finds() {
  let wanted = include_str!("transfers/wanted.txt");
  let found: Vec<String> = LEDGERS
    .iter()
    .flat_map(|it| read(*it, &meta(*it)))
    .collect();
  let wanted: Vec<&str> = wanted.lines().collect();
  assert_eq!(found.len(), wanted.len());
  for (found, wanted) in found.iter().zip(&wanted) {
    assert_eq!(found, wanted);
  }
  let ways: BTreeSet<&str> = wanted
    .iter()
    .filter_map(|it| it.split(' ').nth(1))
    .collect();
  let all = [
    "account_merge",
    "claim_claimable_balance",
    "contract",
    "create_account",
    "destroyed",
    "issued",
    "path_payment",
    "payment",
    "trade",
  ];
  assert_eq!(ways, BTreeSet::from(all));
}

// one transaction with a trade in it, changed by the caller
fn refused(change: impl Fn(&mut TransactionMeta, usize)) -> String {
  let sequence = LEDGERS[0];
  let mut damaged = meta(sequence);
  let lines = read(sequence, &damaged);
  let trade = lines.iter().find(|it| it.contains(" trade ")).unwrap();
  let moment = trade.split(' ').next().unwrap();
  let place: Vec<usize> = moment.split('-').map(|it| it.parse().unwrap()).collect();
  let LedgerCloseMeta::V2(ledger) = &mut damaged else {
    panic!("another version of a ledger");
  };
  let mut transactions = ledger.tx_processing.to_vec();
  change(&mut transactions[place[1]].tx_apply_processing, place[2]);
  ledger.tx_processing = VecM::try_from(transactions).unwrap();
  let error = LedgerTransfers::read(sequence, &damaged).unwrap_err();
  error.to_string()
}

#[test]
fn a_transaction_without_events_is_an_error() {
  let error = refused(|transaction, _| {
    *transaction = TransactionMeta::V3(TransactionMetaV3::default());
  });
  assert!(error.contains("lacks the events"), "{error}");
}

#[test]
fn a_trade_that_lost_an_event_is_an_error() {
  let error = refused(|transaction, operation| {
    let TransactionMeta::V4(transaction) = transaction else {
      panic!("another version of a transaction");
    };
    let mut operations: Vec<OperationMetaV2> = transaction.operations.to_vec();
    let mut events = operations[operation].events.to_vec();
    events.pop();
    operations[operation].events = VecM::try_from(events).unwrap();
    transaction.operations = VecM::try_from(operations).unwrap();
  });
  assert!(error.contains("trades have"), "{error}");
}
