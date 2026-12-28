//! Compares what is read from ledgers with the lines of another program,
//! which was written from the same description and shares no code with this one.

#![allow(clippy::unwrap_used, clippy::panic, clippy::arithmetic_side_effects)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use sha2::{Digest, Sha256};
use soroscan_indexer::args::hex;
use soroscan_indexer::history::build::{Builder, Span};
use soroscan_indexer::history::dump::{Day, day_lines, day_name, day_of, transaction_line};
use soroscan_indexer::history::ledger::LedgerFacts;
use soroscan_indexer::history::manifest::Manifest;
use soroscan_indexer::history::model::{Address, LifeEvent, Program, Subject};
use soroscan_indexer::history::reader::{Lake, Reader};
use soroscan_indexer::history::room::Room;
use soroscan_indexer::lake::{decode, object_key};
use stellar_strkey::{Contract, ed25519};
use stellar_xdr::{
  ContractEvent, ContractEventBody, Hash, LedgerCloseMeta, LedgerCloseMetaBatch, LedgerEntryChange,
  LedgerEntryData, Limits, ScVal, TransactionMeta, TransactionMetaV4, VecM, WriteXdr,
};

fn folder(name: &str) -> PathBuf {
  Path::new(env!("CARGO_MANIFEST_DIR"))
    .join("tests")
    .join(name)
}

fn meta(lake: &Path, sequence: u32) -> LedgerCloseMeta {
  let compressed = std::fs::read(lake.join(object_key(sequence))).unwrap();
  decode(sequence, &compressed).unwrap()
}

fn read(lake: &Path, sequence: u32) -> LedgerFacts {
  LedgerFacts::read(sequence, &meta(lake, sequence)).unwrap()
}

fn lines(ledger: &LedgerFacts) -> Vec<u8> {
  let transactions = ledger.transactions.iter().enumerate();
  let line = |(place, transaction)| transaction_line(ledger.sequence, place, transaction);
  transactions.flat_map(line).collect()
}

#[test]
fn real_ledgers_give_the_same_lines() {
  let first_ones = 2..=10;
  let around_an_upgrade = 65_633_432..=65_633_434;
  let mut sum = Sha256::new();
  for sequence in first_ones.chain(around_an_upgrade) {
    sum.update(lines(&read(&folder("fixtures"), sequence)));
  }
  let wanted = "ef15b473755ec0df09b86c2cd8fd3cb74fb7abc9c146c60a529ec64683ee742a";
  assert_eq!(hex(&sum.finalize()), wanted);
}

// compares the lines of all ledgers in a folder and returns their differences
// between events and entries
fn compare_made_up(name: &str) -> Vec<String> {
  let folder = folder(name);
  let lake = Lake::Folder(folder.clone());
  let mut differences = Vec::new();
  let mut transactions = Vec::new();
  let mut days: BTreeMap<u32, Day> = BTreeMap::new();
  for sequence in lake.sequences(90_000_000, 90_001_000).unwrap() {
    let ledger = read(&folder, sequence);
    let found = ledger.differences.iter();
    differences.extend(found.map(|difference| format!("{sequence} {difference}")));
    transactions.extend(lines(&ledger));
    let day = days.entry(day_of(ledger.close_time)).or_default();
    day.add(&ledger);
  }
  let days = days
    .iter()
    .flat_map(|(day, sums)| day_lines(&day_name(*day).unwrap(), sums));
  for (name, found) in [
    ("transactions.jsonl", transactions),
    ("days.jsonl", days.collect()),
  ] {
    let wanted = std::fs::read_to_string(folder.join(name)).unwrap();
    assert_eq!(String::from_utf8(found).unwrap(), wanted, "{name}");
  }
  differences.sort_unstable();
  differences
}

// forged events, sums beyond 128 bits, calls of what is no contract and other
// things that are possible but that nobody has done yet
#[test]
fn made_up_ledgers_give_the_same_lines() {
  assert_eq!(compare_made_up("made-up"), Vec::<String>::new());
}

// accounts that come, go and pay in every order within a ledger, and an upgrade
// that changes balances, which no event tells
#[test]
fn made_up_accounts_give_the_same_lines() {
  let account = "GDG6JBJXZIWCQCCP6VQIE3IOMOELPRL2KFEXU3FVN44XFCPFF72BWXMH";
  let holder = "GBXEKODNV2YLQ3NBVRGGBEAB2HUXH6IDCTYLOCIXKJSIMXCC3RV2PXYB";
  let pool = "LBHGZCURXOXD7H3PFZI2BSDTBVSQOIZOKX76DYWUFMQ26UWIAUIVQ7Y6";
  let token = "MADE-GBBYDXBKWFBIKFQMQCDFTLXAAXKREVNN24TEWMMNA7DUC4USY5CCYDF6";
  let of_upgrade = |difference: String| format!("90000231 {difference}");
  let wanted = [
    difference(holder, token, 0, -9),
    difference(account, "XLM", 3, 50_000_003),
    difference(pool, token, 0, -1),
  ];
  let found = compare_made_up("made-up-accounts");
  assert_eq!(found, wanted.map(of_upgrade));
}

fn edit<T: Clone, const MAX: u32>(list: &mut VecM<T, MAX>, edit: impl Fn(&mut T)) {
  let mut items = list.to_vec();
  items.iter_mut().for_each(edit);
  *list = items.try_into().unwrap();
}

type Damage = fn(&mut TransactionMetaV4);

fn damaged(mut meta: LedgerCloseMeta, damage: Damage) -> LedgerCloseMeta {
  let damage = |meta: &mut TransactionMeta| {
    if let TransactionMeta::V4(meta) = meta {
      damage(meta);
    }
  };
  match &mut meta {
    LedgerCloseMeta::V0(ledger) => edit(&mut ledger.tx_processing, |transaction| {
      damage(&mut transaction.tx_apply_processing);
    }),
    LedgerCloseMeta::V1(ledger) => edit(&mut ledger.tx_processing, |transaction| {
      damage(&mut transaction.tx_apply_processing);
    }),
    LedgerCloseMeta::V2(ledger) => edit(&mut ledger.tx_processing, |transaction| {
      damage(&mut transaction.tx_apply_processing);
    }),
  }
  meta
}

// no hash covers these events, so an archive without them passes every other check
#[test]
fn a_successful_call_without_the_event_of_its_start_is_an_error() {
  let sequence = 65_633_432;
  let whole = meta(&folder("fixtures"), sequence);
  let all_missing: Damage = |meta| meta.diagnostic_events = VecM::default();
  let another_call_first: Damage = |meta| {
    let mut events = meta.diagnostic_events.to_vec();
    events.reverse();
    meta.diagnostic_events = events.try_into().unwrap();
  };
  for damage in [all_missing, another_call_first] {
    let error = LedgerFacts::read(sequence, &damaged(whole.clone(), damage)).unwrap_err();
    assert!(
      error.to_string().contains("no event of its start"),
      "{error}"
    );
  }
  let unchanged = LedgerFacts::read(sequence, &damaged(whole, |_| {}));
  assert_eq!(unchanged.unwrap(), read(&folder("fixtures"), sequence));
}

/// What an account received, sent and paid, and its balance before and after.
type Story = (&'static str, [&'static str; 3], [i128; 2]);

// one account is merged three times, the other one gets its XLM each time
const MERGED_AGAIN: [Story; 4] = [
  (
    "GBFMZRX2GMDDFDYKNMYRCBAQG5BGCSVLYMOXCJ5ZHHI5ZQ2OOA7NRZCK",
    ["4 448763810834884", "0 0", "0 0"],
    [0, 448_763_810_834_884],
  ),
  (
    "GCE7TL7PIVI5XUYDGO36IJCRDGQW6ZVA6RGDVBSYZV3Z4CPSEMNOU5T2",
    ["2 299175707223256", "4 448763810834884", "1 400"],
    [149_588_103_612_028, 0],
  ),
  (
    "GCQDXNPSH524RF7EISN3NLFIFEKJYTVCTL7ZNNW5MGOBLTRHJBRKAWJH",
    ["0 0", "1 18876522", "1 100"],
    [8_920_348_784, 8_901_472_162],
  ),
  (
    "GDA7DLK5NOB6BQDIGOSQJY3GFXR6CFZMND3HZLINUATEXA4ZE3VSFWX7",
    ["1 18876522", "0 0", "0 0"],
    [2_086_217_416, 2_105_093_938],
  ),
];

// one account is merged and created again, and loses XLM on the way
const BACK_AGAIN: [Story; 2] = [
  (
    "GBAFRKLK27JOQE6GMBO2WCPWFKKVTXOQUKJWUZL3T6Y3HX75VXIZS5PF",
    ["1 5000000000", "3 5010000000", "1 400"],
    [4_889_995_500, 4_879_995_100],
  ),
  (
    "GCN4XKVWPA7DERDP36CC7FW3P3EFGHQBKDMSHX23AKNLS6TSFT2QFFLX",
    ["3 4909995100", "2 5010000000", "0 0"],
    [54_059_972_400, 53_959_967_500],
  ),
];

// the network made and lost XLM here, by faults that it had until protocol 8
#[test]
fn flows_follow_the_balances_through_old_faults() {
  for (sequence, wanted) in [
    (9_993_097, MERGED_AGAIN.as_slice()),
    (10_441_557, BACK_AGAIN.as_slice()),
  ] {
    let ledger = read(&folder("fixtures"), sequence);
    assert_eq!(ledger.differences, []);
    let network = &ledger.sums.network;
    assert_eq!((network.accounts_created, network.accounts_removed), (1, 1));
    let mut found: Vec<_> = ledger.flows.iter().collect();
    found.sort_by_key(|((address, _), _)| address.to_string());
    assert_eq!(found.len(), wanted.len());
    for (((address, token), flow), (account, tallies, [before, after])) in
      found.into_iter().zip(wanted)
    {
      assert_eq!(
        (address.to_string(), token.name()),
        ((*account).to_owned(), b"XLM".to_vec())
      );
      let sums = flow.sums();
      let found = [sums.received, sums.sent, sums.fees];
      let found = found.map(|tally| format!("{} {}", tally.count, tally.total));
      assert_eq!(found, tallies.map(str::to_owned));
      assert_eq!(sums.change().fitting(), Some(after - before));
    }
  }
}

#[test]
fn events_and_entries_of_real_ledgers_tell_the_same() {
  let first_ones = 2..=13;
  let around_an_upgrade = 65_633_432..=65_633_434;
  let mut flows = 0;
  for sequence in first_ones.chain(around_an_upgrade) {
    let ledger = read(&folder("fixtures"), sequence);
    assert_eq!(ledger.differences, [], "{sequence}");
    flows += ledger.flows.len();
  }
  assert!(flows > 1000, "{flows}");
}

fn code(text: &str) -> [u8; 32] {
  text.parse::<Hash>().unwrap().0
}

fn contract(text: &str) -> [u8; 32] {
  text.parse::<Contract>().unwrap().0
}

fn account(text: &str) -> Address {
  Address::Account(text.parse::<ed25519::PublicKey>().unwrap().0)
}

// in each of these ledgers only one transaction did something of the kind
#[test]
fn real_ledgers_tell_what_happened_to_contracts_and_codes() {
  let upgraded = contract("CCQQ2ATUADS7PLK6ZSQUJHAIOSHO4BOU623APK2VVMD2VTPRQE2R4VNI");
  for (sequence, place, wanted) in [
    (
      53_761_201,
      186,
      vec![LifeEvent::Uploaded {
        code: code("24f1456544ebc25a598792c4f64113711ff78ad6d9bda95e057ed2ade7c23800"),
        until: 55_834_800,
      }],
    ),
    (
      58_762_775,
      102,
      vec![LifeEvent::Created {
        contract: contract("CADSMXX5LVL3CEPCGHSUHAVTAATVU6O43MAJIIWRA3I7GSV6WOQ63QYT"),
        program: Program::Wasm(code(
          "0a41411f7250a78da15d6cd6cf78086e19d98bc917dd0a51e03a34f5ab969781",
        )),
        until: 60_836_374,
        // not the one that sent the transaction
        deployer: Some(account(
          "GC2C7AWLS2FMFTQAHW3IBUB4ZXVP4E37XNLEF2IK7IVXBB6CMEPCSXFO",
        )),
      }],
    ),
    (
      63_493_989,
      179,
      vec![
        LifeEvent::Changed {
          contract: upgraded,
          program: Program::Wasm(code(
            "bfab576fb405952fdeb0c502e3f662668601f3b63111bcf034c240cea4b6240d",
          )),
          before: Program::Wasm(code(
            "76d2ba826c1b5a7b6cc0aaebe058cc3ffc373c2171f90d63ebb7481a28f577bd",
          )),
        },
        LifeEvent::Restored {
          subject: Subject::Contract(upgraded),
          until: 65_567_588,
        },
      ],
    ),
    (
      58_764_611,
      129,
      vec![
        LifeEvent::Restored {
          subject: Subject::Contract(contract(
            "CAZXRTOKNUQ2JQQF3NCRU7GYMDJNZ2NMQN6IGN4FCT5DWPODMPVEXSND",
          )),
          until: 60_838_210,
        },
        LifeEvent::Restored {
          subject: Subject::Code(code(
            "900c33b69cbe34748df4443f7681775a02b30599e3bab9c7c9f8b3225a3b1f1b",
          )),
          until: 60_838_210,
        },
      ],
    ),
    (
      53_761_333,
      117,
      vec![
        LifeEvent::Extended {
          subject: Subject::Contract(contract(
            "CC4QKBXXYJSGTZKE2VQCHORCOW2TD5EOHQROMF5T7FZOKATAVCXCVHTZ",
          )),
          until: 56_871_732,
        },
        LifeEvent::Extended {
          subject: Subject::Code(code(
            "bd0fb75786a3e0c4e402f768a3b9cd2ba4ec8f8940e91ccae252cc5d4f74f12a",
          )),
          until: 56_871_732,
        },
      ],
    ),
  ] {
    let transactions = read(&folder("fixtures"), sequence).transactions;
    let lives = transactions
      .into_iter()
      .map(|transaction| transaction.lives);
    let found: Vec<_> = lives
      .enumerate()
      .filter(|(_, lives)| !lives.is_empty())
      .collect();
    assert_eq!(found, [(place, wanted)], "{sequence}");
  }
}

fn raise(event: &mut ContractEvent) {
  let ContractEventBody::V0(body) = &mut event.body;
  if let ScVal::I128(amount) = &body.data {
    body.data = ScVal::from(i128::from(amount) + 5);
  }
}

// each changes the only transaction with one operation, which is a payment
const RAISED_PAYMENT: Damage = |meta| {
  if meta.operations.len() == 1 {
    edit(&mut meta.operations, |operation| {
      edit(&mut operation.events, raise)
    });
  }
};
const RAISED_FEE: Damage = |meta| {
  if meta.operations.len() == 1 {
    edit(&mut meta.events, |event| raise(&mut event.event));
  }
};
const RAISED_BALANCE: Damage = |meta| {
  if meta.operations.len() == 1 {
    edit(&mut meta.operations, |operation| {
      let mut changes = operation.changes.0.to_vec();
      if let Some(LedgerEntryChange::Updated(entry)) = changes.last_mut()
        && let LedgerEntryData::Account(account) = &mut entry.data
      {
        account.balance += 5;
      }
      operation.changes.0 = changes.try_into().unwrap();
    });
  }
};

const PAYER: &str = "GCQDXNPSH524RF7EISN3NLFIFEKJYTVCTL7ZNNW5MGOBLTRHJBRKAWJH";
const PAYEE: &str = "GDA7DLK5NOB6BQDIGOSQJY3GFXR6CFZMND3HZLINUATEXA4ZE3VSFWX7";

fn difference(holder: &str, token: &str, told: i64, shown: i64) -> String {
  format!("{holder} {token}: events and fees tell a change of {told}, the entries show {shown}")
}

// neither events nor entries are covered by a hash, so only the comparison of
// the two can show that one of them is wrong
#[test]
fn a_wrong_amount_shows_with_both_numbers() {
  let sequence = 9_993_097;
  let whole = meta(&folder("fixtures"), sequence);
  for (damage, wanted) in [
    (
      RAISED_PAYMENT,
      vec![
        difference(PAYER, "XLM", -18_876_627, -18_876_622),
        difference(PAYEE, "XLM", 18_876_527, 18_876_522),
      ],
    ),
    (
      RAISED_FEE,
      vec![difference(PAYER, "XLM", -18_876_627, -18_876_622)],
    ),
    (
      RAISED_BALANCE,
      vec![difference(PAYEE, "XLM", 18_876_522, 18_876_527)],
    ),
  ] {
    let ledger = LedgerFacts::read(sequence, &damaged(whole.clone(), damage)).unwrap();
    let found = ledger.differences.iter().map(ToString::to_string);
    let mut found: Vec<String> = found.collect();
    found.sort_unstable();
    assert_eq!(found, wanted);
  }
}

fn lake_of(name: &str, ledgers: Vec<(u32, LedgerCloseMeta)>) -> PathBuf {
  let lake = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
  if lake.exists() {
    std::fs::remove_dir_all(&lake).unwrap();
  }
  for (sequence, meta) in ledgers {
    let batch = LedgerCloseMetaBatch {
      start_sequence: sequence,
      end_sequence: sequence,
      ledger_close_metas: vec![meta].try_into().unwrap(),
    };
    let raw = batch.to_xdr(Limits::none()).unwrap();
    let path = lake.join(object_key(sequence));
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, zstd::encode_all(raw.as_slice(), 0).unwrap()).unwrap();
  }
  lake
}

#[test]
fn a_difference_is_logged_and_the_dump_goes_on() {
  let sequence = 9_993_097;
  let ledger = damaged(meta(&folder("fixtures"), sequence), RAISED_PAYMENT);
  let lake = lake_of("logged", vec![(sequence, ledger)]);
  let number = sequence.to_string();
  let dump = Command::new(env!("CARGO_BIN_EXE_indexer"))
    .args(["history", "dump", "--first", &number, "--last", &number])
    .args([Path::new("--lake"), &lake, Path::new("--out"), &lake])
    .output()
    .unwrap();
  let said = String::from_utf8(dump.stderr).unwrap();
  assert!(dump.status.success(), "{said}");
  let wanted = difference(PAYEE, "XLM", 18_876_527, 18_876_522);
  assert!(
    said.contains(&format!("history: ledger {sequence}: {wanted}\n")),
    "{said}"
  );
  assert!(said.contains(" 2 differences "), "{said}");
}

#[tokio::test]
async fn a_difference_is_counted_and_the_build_goes_on() {
  let [before, wrong, last] = [65_633_432, 65_633_433, 65_633_434];
  let whole = |sequence| (sequence, meta(&folder("fixtures"), sequence));
  let ledger = damaged(whole(wrong).1, RAISED_PAYMENT);
  let differences = LedgerFacts::read(wrong, &ledger).unwrap().differences;
  assert!(differences.len() > 10);

  let lake = lake_of("counted", vec![whole(before), (wrong, ledger), whole(last)]);
  let index = lake.join("index");
  let reader = Reader {
    lake: Lake::Folder(lake),
    requests: 3,
    threads: 2,
  };
  let room = Room {
    folder: index.clone(),
    keep_free: None,
  };
  let spans = [wrong, last].map(|sequence| Span {
    first: sequence,
    last: sequence,
  });
  let builder = Builder::open(reader, room, true).unwrap();
  builder.build(&spans).await.unwrap();
  let segments = Manifest::load(&index).unwrap().unwrap().segments;
  let counted: Vec<u64> = segments
    .iter()
    .map(|segment| segment.counts.differences)
    .collect();
  assert_eq!(counted, [u64::try_from(differences.len()).unwrap(), 0]);
}
