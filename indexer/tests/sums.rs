//! Runs `history calls` and `history totals` on small indexes, as a user does.

#![allow(clippy::unwrap_used, clippy::panic, clippy::arithmetic_side_effects)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use soroscan_indexer::args::hex;
use soroscan_indexer::extract::extract;
use soroscan_indexer::history::build::{Builder, Span};
use soroscan_indexer::history::reader::{Lake, Reader};
use soroscan_indexer::history::room::Room;
use soroscan_indexer::lake::{decode, object_key};
use soroscan_indexer::verify::header_entry;
use stellar_strkey::Contract;
use stellar_xdr::{LedgerCloseMeta, Limits, ReadXdr, ScVal, ScVec, VecM};

fn folder(name: &str) -> PathBuf {
  Path::new(env!("CARGO_MANIFEST_DIR"))
    .join("tests")
    .join(name)
}

fn meta(lake: &str, sequence: u32) -> LedgerCloseMeta {
  let compressed = std::fs::read(folder(lake).join(object_key(sequence))).unwrap();
  decode(sequence, &compressed).unwrap()
}

async fn index(name: &str, lake: &str, spans: &[(u32, u32)]) -> PathBuf {
  let index = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
  if index.exists() {
    std::fs::remove_dir_all(&index).unwrap();
  }
  // names can be shared only by an index that starts where the archive does
  let separate = spans.first().is_some_and(|span| span.0 > 2);
  build(&index, lake, spans, separate).await;
  index
}

// also reads the ledger before the first one
async fn build(index: &Path, lake: &str, spans: &[(u32, u32)], separate: bool) {
  let reader = Reader {
    lake: Lake::Folder(folder(lake)),
    requests: 3,
    threads: 2,
  };
  let room = Room {
    folder: index.to_owned(),
    keep_free: None,
  };
  let spans: Vec<Span> = spans
    .iter()
    .map(|(first, last)| Span {
      first: *first,
      last: *last,
    })
    .collect();
  let builder = Builder::open(reader, room, separate).unwrap();
  builder.build(&spans).await.unwrap();
}

fn files(index: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
  let mut folders = vec![index.to_owned()];
  let mut files = BTreeMap::new();
  while let Some(folder) = folders.pop() {
    for entry in std::fs::read_dir(folder).unwrap() {
      let path = entry.unwrap().path();
      if path.is_dir() {
        folders.push(path);
      } else {
        let name = path.strip_prefix(index).unwrap().to_owned();
        files.insert(name, std::fs::read(path).unwrap());
      }
    }
  }
  files
}

fn run(index: &Path, words: &[&str]) -> Result<Vec<u8>, String> {
  let ended = Command::new(env!("CARGO_BIN_EXE_indexer"))
    .arg("history")
    .args(words)
    .arg("--dir")
    .arg(index)
    .output()
    .unwrap();
  let said = String::from_utf8(ended.stderr).unwrap();
  if ended.status.success() {
    return Ok(ended.stdout);
  }
  assert!(ended.stdout.is_empty(), "{:?}", ended.stdout);
  Err(said)
}

#[tokio::test]
async fn calls_have_the_bytes_of_their_names_and_need_no_event() {
  let index = index("odd-names", "made-up", &[(90_000_002, 90_000_004)]).await;
  let calls = |first, last| run(&index, &["calls", "--first", first, "--last", last]);
  let contract: Contract = "CBOOCGZSVRSZFRE4U2NWR2B4RXYVJWRCBTGOUD2JPI2TDJPWMTJX7FZP"
    .parse()
    .unwrap();
  let contract = hex(&contract.0);
  let found = calls("90000002", "90000004").unwrap();
  let wanted = [
    format!("90000002,{contract},\"\",0,1\n").into_bytes(),
    [
      format!("90000002,{contract},").as_bytes(),
      b"\"a\"\"\\\n\0\x7f\xff\",0,1\n",
    ]
    .concat(),
    format!("90000003,{contract},safe_transfer,1,0\n").into_bytes(),
  ];
  assert_eq!(
    String::from_utf8_lossy(&found),
    String::from_utf8_lossy(&wanted.concat())
  );
  assert_eq!(found, wanted.concat());
  assert_eq!(calls("90000004", "90000004").unwrap(), b"");
  for (first, last) in [
    ("90000001", "90000002"),
    ("90000004", "90000005"),
    ("90000003", "90000002"),
  ] {
    calls(first, last).unwrap_err();
  }
}

// the old way to find a call is by the start that the network logged
#[tokio::test]
async fn calls_are_as_many_as_the_network_started() {
  let [first, last] = [65_633_433, 65_633_434];
  let mut wanted: BTreeMap<String, u64> = BTreeMap::new();
  for sequence in first..=last {
    for call in extract(&meta("fixtures", sequence)).unwrap().calls {
      let function = String::from_utf8(call.function).unwrap();
      let group = format!("{sequence},{},{function}", hex(&call.contract));
      *wanted.entry(group).or_default() += 1;
    }
  }
  let index = index("started", "fixtures", &[(first, first), (last, last)]).await;
  let words = [first, last].map(|ledger| ledger.to_string());
  let calls = run(
    &index,
    &["calls", "--first", &words[0], "--last", &words[1]],
  );
  let calls = String::from_utf8(calls.unwrap()).unwrap();
  let found = calls.lines().map(|line| {
    let mut fields = line.rsplitn(3, ',');
    let mut count = || fields.next().unwrap().parse::<u64>().unwrap();
    let count = count() + count();
    (fields.next().unwrap().to_owned(), count)
  });
  let found: BTreeMap<String, u64> = found.collect();
  assert_eq!(found, wanted);
  assert!(calls.contains(",1\n"), "{calls}");
}

// what the old way reads of these calls does not go through the index
#[tokio::test]
async fn kept_calls_have_the_hash_fee_and_arguments_of_their_transaction() {
  let [first, last] = [65_633_433, 65_633_434];
  let mut wanted = Vec::new();
  for sequence in first..=last {
    for call in extract(&meta("fixtures", sequence)).unwrap().calls {
      let function = String::from_utf8(call.function).unwrap();
      let (contract, hash) = (hex(&call.contract), hex(&call.tx_hash));
      let fee = call.fee_charged;
      let line = format!("{sequence},{contract},{function},{hash},{fee}");
      wanted.push((line, call.args));
    }
  }
  let index = index("kept", "fixtures", &[(first, first), (last, last)]).await;
  let words = [first, last].map(|ledger| ledger.to_string());
  let range = ["--first", &words[0], "--last", &words[1]];
  let found = run(&index, &[&["calls", "--kept"], range.as_slice()].concat()).unwrap();
  let found = String::from_utf8(found).unwrap();
  let found: Vec<(String, ScVal)> = found.lines().map(line_and_arguments).collect();
  assert!(found.len() > 100, "{}", found.len());
  assert_eq!(found, wanted);
}

// the network logs a single argument without its list, and none as void
fn line_and_arguments(line: &str) -> (String, ScVal) {
  let (line, arguments) = line.rsplit_once(',').unwrap();
  let xdr = STANDARD.decode(arguments).unwrap();
  let arguments: VecM<ScVal> = VecM::from_xdr(xdr, Limits::none()).unwrap();
  let arguments = match arguments.as_slice() {
    [] => ScVal::Void,
    [single] => single.clone(),
    _ => ScVal::Vec(Some(ScVec(arguments))),
  };
  (line.to_owned(), arguments)
}

// the result of this fee bump says 8591292 and leaves out a refund of 2392706
#[tokio::test]
async fn a_kept_call_has_the_outer_hash_and_the_fee_less_the_refund() {
  let index = index("fee-bump", "made-up", &[(90_000_102, 90_000_102)]).await;
  let range = ["--first", "90000102", "--last", "90000102"];
  let found = run(&index, &[&["calls", "--kept"], range.as_slice()].concat()).unwrap();
  let found = String::from_utf8(found).unwrap();
  let fields: Vec<&str> = found.trim_end().split(',').collect();
  let hash = "7d7d5e0b527a71a06baf8e79946dc195e804c86a7f7b264f47dea6ca30c0c4a7";
  assert_eq!(fields[2..5], ["submit", hash, "6198586"]);
  assert_eq!(fields.len(), 6);
}

// the manifest in the folder of the fixtures is one of the program that wrote
// format 3, about the same ledgers
#[tokio::test]
async fn an_index_of_format_3_goes_on() {
  let whole = index("whole", "fixtures", &[(2, 5), (6, 13)]).await;
  let begun = index("begun", "fixtures", &[(2, 5)]).await;
  let manifest = std::fs::read(folder("fixtures/format-3.json")).unwrap();
  std::fs::write(begun.join("manifest.json"), manifest).unwrap();
  build(&begun, "fixtures", &[(6, 13)], false).await;
  assert_eq!(files(&begun), files(&whole));
}

// the headers tell how many coins there are and how many went into fees
#[tokio::test]
async fn all_coins_are_held_or_were_paid_in_fees() {
  let index = index("first-ledgers", "fixtures", &[(2, 5), (6, 13)]).await;
  let last = meta("fixtures", 13);
  let header = &header_entry(&last).header;
  let (coins, fees) = (header.total_coins, header.fee_pool);
  assert_eq!(coins, 1_000_000_000_000_000_000);
  assert!(fees > 0);
  let held = coins - fees;
  let wanted = format!(
    "ledger,token,minted,burned,clawed_back,fees,accounts,contracts,pools,held,claimable\n\
     13,XLM,{coins},0,0,{fees},{held},0,0,{held},0\n"
  );
  for words in [["totals"].as_slice(), &["totals", "--token", "XLM"]] {
    let found = run(&index, words).unwrap();
    assert_eq!(String::from_utf8(found).unwrap(), wanted);
  }
  let said = run(&index, &["totals", "--token=XLM", "--token=USD-G"]).unwrap_err();
  assert!(said.contains("the index has no sums of USD-G"), "{said}");
}
