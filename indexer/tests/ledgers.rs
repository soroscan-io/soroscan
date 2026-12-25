#![allow(
  clippy::unwrap_used,
  clippy::panic,
  clippy::indexing_slicing,
  clippy::arithmetic_side_effects
)]

mod signed;

use proptest::prelude::*;
use signed::{SignedCall, signed_calls};
use soroscan_indexer::args::hex;
use soroscan_indexer::extract::{extract, omits_diagnostics};
use soroscan_indexer::lake::{STACK_BYTES, decode, object_key};
use soroscan_indexer::remote::CheckedLedger;
use soroscan_indexer::store::rows_of;
use soroscan_indexer::verify::verify;
use stellar_strkey::Contract;
use stellar_xdr::{
  ContractEvent, ContractEventBody, ContractEventType, ContractEventV0, DiagnosticEvent,
  ExtendFootprintTtlResult, ExtensionPoint, GeneralizedTransactionSet, LedgerCloseMeta,
  LedgerCloseMetaBatch, LedgerCloseMetaV2, LedgerEntryChanges, Limits, OperationResult,
  OperationResultTr, RestoreFootprintResult, ScBytes, ScMap, ScMapEntry, ScSymbol, ScVal, ScVec,
  SorobanTransactionMeta, SorobanTransactionMetaExt, TransactionMeta, TransactionMetaV3,
  TransactionResultResult, VecM, WriteXdr,
};

// real pubnet ledgers around the protocol 30 upgrade
const FIRST: u32 = 65_633_432;
const LAST: u32 = 65_633_434;

fn read(sequence: u32) -> LedgerCloseMeta {
  decode(sequence, &compressed(sequence)).unwrap()
}

fn compressed(sequence: u32) -> Vec<u8> {
  let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
  std::fs::read(root.join(object_key(sequence))).unwrap()
}

fn tampered(change: impl FnOnce(&mut LedgerCloseMetaV2)) -> LedgerCloseMeta {
  let LedgerCloseMeta::V2(mut meta) = read(FIRST) else {
    panic!("fixture has another version");
  };
  change(&mut meta);
  LedgerCloseMeta::V2(meta)
}

#[test]
fn accepts_a_chain_of_real_ledgers() {
  let mut previous = None;
  for sequence in FIRST..=LAST {
    let meta = read(sequence);
    previous = Some(verify(sequence, &meta, previous).unwrap());
  }
}

// one argument is reported without its list
fn arguments(reported: &ScVal, signed: usize) -> Vec<ScVal> {
  if signed != 1
    && let ScVal::Vec(Some(values)) = reported
  {
    return values.to_vec();
  }
  if signed == 0 {
    return vec![];
  }
  vec![reported.clone()]
}

#[test]
fn finds_the_calls_users_signed_and_counts_every_transaction_once() {
  for sequence in FIRST..=LAST {
    let meta = read(sequence);
    let found = extract(&meta).unwrap();
    let mut signed = signed_calls(sequence, &meta).unwrap();
    let total = usize::try_from(found.successful + found.failed).unwrap();
    assert_eq!(total, signed.len());
    for call in found.calls {
      let wanted = signed.remove(&call.tx_hash).unwrap().unwrap();
      let args = arguments(&call.args, wanted.args.len());
      let (contract, function) = (call.contract, call.function);
      assert_eq!(
        SignedCall {
          contract,
          function,
          args
        },
        wanted
      );
    }
  }
}

// times, counts and fees as Horizon reports them for the same ledgers
#[test]
fn matches_known_values_across_a_protocol_upgrade() {
  for (sequence, closed_at, transactions, calls, hash, contract, function, fee) in [
    (
      65_633_432,
      "2026-11-23T17:00:06Z",
      594,
      35,
      "8e0180f7bd35f855efb85237df6320ce8473a9bf744e98427492ba3d3a376ed2",
      "CA6XIZJXNW7ZTWGSA6VYQDTEUW3ZDAEPMA7YSONIQJZ4CWDIBZ5A2ZRF",
      "sm",
      61_261,
    ),
    (
      65_633_433,
      "2026-11-23T17:00:11Z",
      414,
      85,
      "886ab8a1c1d2b576c7bc38cdaf0aab847107c465dd942ea52b4c6aba2b3732c5",
      "CBGSBKYMYO6OMGHQXXNOBRGVUDFUDVC2XLC3SXON5R2SNXILR7XCKKY3",
      "harvest",
      17_208,
    ),
    (
      65_633_434,
      "2026-11-23T17:00:16Z",
      520,
      64,
      "05966a2b0a4dc818ba0419bd5e0e970871b756bd64d973d3d42793b2ac53e59b",
      "CBGSBKYMYO6OMGHQXXNOBRGVUDFUDVC2XLC3SXON5R2SNXILR7XCKKY3",
      "harvest",
      17_208,
    ),
  ] {
    let found = extract(&read(sequence)).unwrap();
    assert_eq!(found.closed_at().unwrap().to_string(), closed_at);
    assert_eq!(found.successful + found.failed, transactions);
    assert_eq!(found.calls.len(), calls);
    let call = found.calls.iter().find(|call| hex(&call.tx_hash) == hash);
    let call = call.unwrap();
    assert_eq!(Contract(call.contract).to_string().as_str(), contract);
    assert_eq!(call.function, function.as_bytes());
    assert_eq!(call.fee_charged, fee);
  }
}

fn event(label: &str, function: &str) -> DiagnosticEvent {
  let symbol = |text: &str| ScVal::Symbol(ScSymbol(text.try_into().unwrap()));
  let contract = ScVal::Bytes(ScBytes(vec![7; 32].try_into().unwrap()));
  let topics = vec![symbol(label), contract, symbol(function)];
  DiagnosticEvent {
    in_successful_contract_call: true,
    event: ContractEvent {
      ext: ExtensionPoint::V0,
      contract_id: None,
      type_: ContractEventType::Diagnostic,
      body: ContractEventBody::V0(ContractEventV0 {
        topics: topics.try_into().unwrap(),
        data: ScVal::U32(9),
      }),
    },
  }
}

#[test]
fn only_the_first_call_of_a_transaction_counts() {
  let meta = tampered(|meta| {
    let mut processing = meta.tx_processing.to_vec();
    processing.truncate(1);
    let events = vec![
      event("core_metrics", "read_entry"),
      event("fn_call", "transfer"),
      event("fn_call", "inner"),
    ];
    let soroban = SorobanTransactionMeta {
      ext: SorobanTransactionMetaExt::V0,
      events: VecM::default(),
      return_value: ScVal::Void,
      diagnostic_events: events.try_into().unwrap(),
    };
    processing[0].tx_apply_processing = TransactionMeta::V3(TransactionMetaV3 {
      ext: ExtensionPoint::V0,
      tx_changes_before: LedgerEntryChanges(VecM::default()),
      operations: VecM::default(),
      tx_changes_after: LedgerEntryChanges(VecM::default()),
      soroban_meta: Some(soroban),
    });
    meta.tx_processing = processing.try_into().unwrap();
  });
  let calls = extract(&meta).unwrap().calls;
  assert_eq!(calls.len(), 1);
  assert_eq!(calls[0].contract, [7; 32]);
  assert_eq!(calls[0].function, b"transfer");
  assert_eq!(calls[0].args, ScVal::U32(9));
}

#[test]
fn rejects_a_ledger_that_does_not_follow_the_last_one() {
  let meta = read(FIRST);
  assert!(verify(FIRST, &meta, Some([0; 32])).is_err());
  assert!(verify(LAST, &meta, None).is_err());
}

#[test]
fn rejects_changed_header_results_and_transactions() {
  let header = tampered(|meta| meta.ledger_header.header.total_coins += 1);
  let results = tampered(|meta| {
    let mut processing = meta.tx_processing.to_vec();
    processing[0].result.result.fee_charged += 1;
    meta.tx_processing = processing.try_into().unwrap();
  });
  let transactions = tampered(|meta| {
    let GeneralizedTransactionSet::V1(set) = &mut meta.tx_set;
    set.phases = set
      .phases
      .iter()
      .rev()
      .cloned()
      .collect::<Vec<_>>()
      .try_into()
      .unwrap();
  });
  for (meta, reason) in [
    (header, "header does not match"),
    (results, "results do not match"),
    (transactions, "transactions do not match"),
  ] {
    let error = verify(FIRST, &meta, None).unwrap_err().to_string();
    assert!(error.contains(reason), "{error}");
  }
}

#[test]
fn only_a_contract_call_must_have_diagnostic_events() {
  // the first call of the ledger loses its events, and its operation may change
  let without_events = |operation: Option<OperationResultTr>| {
    tampered(|meta| {
      let mut processing = meta.tx_processing.to_vec();
      let call = processing.iter_mut().find(|tx| {
        matches!(&tx.tx_apply_processing, TransactionMeta::V4(meta) if meta.soroban_meta.is_some())
      });
      let call = call.unwrap();
      let TransactionMeta::V4(applied) = &mut call.tx_apply_processing else {
        panic!("fixture has another version");
      };
      applied.diagnostic_events = VecM::default();
      if let Some(operation) = operation {
        let results = vec![OperationResult::OpInner(operation)];
        call.result.result.result = TransactionResultResult::TxSuccess(results.try_into().unwrap());
      }
      meta.tx_processing = processing.try_into().unwrap();
    })
  };
  let extend = OperationResultTr::ExtendFootprintTtl(ExtendFootprintTtlResult::Success);
  let restore = OperationResultTr::RestoreFootprint(RestoreFootprintResult::Success);
  assert!(!omits_diagnostics(&read(FIRST)));
  assert!(omits_diagnostics(&without_events(None)));
  assert!(!omits_diagnostics(&without_events(Some(extend))));
  assert!(!omits_diagnostics(&without_events(Some(restore))));
}

fn nested(depth: usize, maps: bool) -> ScVal {
  (0..depth).fold(ScVal::Void, |value, _| {
    if maps {
      let key = ScVal::Void;
      let entry = ScMapEntry { key, val: value };
      ScVal::Map(Some(ScMap(vec![entry].try_into().unwrap())))
    } else {
      ScVal::Vec(Some(ScVec(vec![value].try_into().unwrap())))
    }
  })
}

// the archive object of a real ledger whose first call has another argument
fn with_argument(argument: &ScVal) -> Vec<u8> {
  let meta = tampered(|meta| {
    let mut processing = meta.tx_processing.to_vec();
    let events = processing
      .iter_mut()
      .find_map(|tx| match &mut tx.tx_apply_processing {
        TransactionMeta::V4(applied) if !applied.diagnostic_events.is_empty() => {
          Some(&mut applied.diagnostic_events)
        }
        TransactionMeta::V4(_)
        | TransactionMeta::V3(_)
        | TransactionMeta::V2(_)
        | TransactionMeta::V1(_)
        | TransactionMeta::V0(_) => None,
      });
    let events = events.unwrap();
    let mut changed = events.to_vec();
    let ContractEventBody::V0(body) = &mut changed[0].event.body;
    body.data = argument.clone();
    *events = changed.try_into().unwrap();
    meta.tx_processing = processing.try_into().unwrap();
  });
  let batch = LedgerCloseMetaBatch {
    start_sequence: FIRST,
    end_sequence: FIRST,
    ledger_close_metas: vec![meta].try_into().unwrap(),
  };
  let raw = batch.to_xdr(Limits::none()).unwrap();
  zstd::stream::encode_all(raw.as_slice(), 1).unwrap()
}

#[test]
fn reads_values_nested_deeper_than_a_contract_can_take() {
  let work = || {
    for (depth, maps, readable) in [
      (140, false, true),
      (140, true, true),
      (350, false, true),
      (280, true, true),
      (600, false, false),
      (600, true, false),
    ] {
      let ledger = decode(FIRST, &with_argument(&nested(depth, maps)))
        .and_then(|meta| rows_of(&CheckedLedger::new(FIRST, &meta)?));
      assert_eq!(ledger.is_ok(), readable, "{depth} {maps}");
    }
  };
  let thread = std::thread::Builder::new().stack_size(STACK_BYTES);
  thread.spawn(work).unwrap().join().unwrap();
}

#[test]
fn rejects_the_wrong_object_and_leftover_bytes() {
  assert!(decode(LAST, &compressed(FIRST)).is_err());
  let mut raw = zstd::stream::decode_all(compressed(FIRST).as_slice()).unwrap();
  raw.extend([0; 4]);
  let longer = zstd::stream::encode_all(raw.as_slice(), 1).unwrap();
  assert!(decode(FIRST, &longer).is_err());
}

proptest! {
  #![proptest_config(ProptestConfig::with_cases(300))]

  #[test]
  fn damaged_ledgers_never_panic(edits in prop::collection::vec((any::<prop::sample::Index>(), any::<u8>()), 1..5)) {
    thread_local! {
      static RAW: Vec<u8> = zstd::stream::decode_all(compressed(FIRST).as_slice()).unwrap();
    }
    let mut raw = RAW.with(Clone::clone);
    for (at, value) in edits {
      let at = at.index(raw.len());
      raw[at] = value;
    }
    if let Ok(meta) = decode(FIRST, &zstd::stream::encode_all(raw.as_slice(), 1).unwrap()) {
      let _ = verify(FIRST, &meta, None);
      let _ = extract(&meta);
    }
  }
}
