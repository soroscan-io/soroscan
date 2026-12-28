//! Made-up ledgers that hold everything an index can keep.

use std::collections::BTreeSet;
use std::path::Path;

use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;

use crate::history::book::{Book, Holding};
use crate::history::chain::Link;
use crate::history::chunk::Chunk;
use crate::history::claims::Claim;
use crate::history::events::{Movement, MovementKind};
use crate::history::flows::{Flow, FlowSums};
use crate::history::ledger::LedgerFacts;
use crate::history::manifest::Segment;
use crate::history::model::{
  Address, Amount, ContractUse, Kind, LifeEvent, Listing, Program, Row, Side, Subject, Token,
  Transaction,
};
use crate::history::room::Room;
use crate::history::store::Store;
use crate::history::sums::{Sums, Tally, Total};

pub const FIRST_LEDGER: u32 = 64_000;
// few names, so that each takes part often
const NAMES: u8 = 10;

pub fn addresses() -> Vec<Address> {
  let kinds = [Address::Account, Address::Contract, Address::Pool];
  let named = |number| kinds.map(|kind| kind([number; 32]));
  (0..NAMES).flat_map(named).collect()
}

pub fn tokens() -> Vec<Token> {
  let named = |number| {
    let issuer = [number; 32];
    [
      Token::Credit4 {
        code: *b"ABC\0",
        issuer,
      },
      Token::Credit12 {
        code: [number; 12],
        issuer,
      },
      Token::Contract(issuer),
    ]
  };
  (0..4).flat_map(named).chain([Token::Native]).collect()
}

fn address() -> impl Strategy<Value = Address> {
  prop::sample::select(addresses())
}

// the first one sends so much that only its newest transactions stay
fn account() -> impl Strategy<Value = Address> {
  prop_oneof![2 => Just(0), 1 => 0..NAMES].prop_map(|number| Address::Account([number; 32]))
}

fn side() -> impl Strategy<Value = Option<Side>> {
  let amount = prop_oneof![
    (0i128..9).prop_map(Amount::Known),
    any::<i128>().prop_map(Amount::Known),
    Just(Amount::Unknown),
    Just(Amount::TooLarge),
  ];
  let side = (prop::sample::select(tokens()), amount);
  prop::option::of(side.prop_map(|(token, amount)| Side { token, amount }))
}

// the first contract runs because the transaction asked for it
fn uses() -> impl Strategy<Value = Vec<ContractUse>> {
  let functions = vec![b"".to_vec(), b"swap".to_vec(), vec![255; 32]];
  let used = (0..NAMES, prop::sample::select(functions));
  prop::collection::vec(used, 1..4).prop_map(|uses| {
    let mut seen = BTreeSet::new();
    let once = uses
      .into_iter()
      .filter(|(contract, _)| seen.insert(*contract));
    let uses = once
      .enumerate()
      .map(|(place, (contract, function))| ContractUse {
        contract: [contract; 32],
        function,
        direct: place == 0,
      });
    uses.collect()
  })
}

fn id() -> impl Strategy<Value = [u8; 32]> {
  (0..NAMES).prop_map(|number| [number; 32])
}

fn subject() -> impl Strategy<Value = Subject> {
  prop_oneof![
    id().prop_map(Subject::Contract),
    id().prop_map(Subject::Code)
  ]
}

fn program() -> impl Strategy<Value = Program> {
  let tag = prop::collection::vec(any::<u8>(), 0..5);
  let reference = (address(), tag).prop_map(|(owner, tag)| Program::Reference { owner, tag });
  prop_oneof![
    id().prop_map(Program::Wasm),
    Just(Program::Token),
    reference
  ]
}

fn life_event() -> impl Strategy<Value = LifeEvent> {
  let created = (id(), program(), any::<u32>(), prop::option::of(address()));
  prop_oneof![
    (id(), any::<u32>()).prop_map(|(code, until)| LifeEvent::Uploaded { code, until }),
    created.prop_map(|(contract, program, until, deployer)| LifeEvent::Created {
      contract,
      program,
      until,
      deployer,
    }),
    (id(), program(), program()).prop_map(|(contract, program, before)| LifeEvent::Changed {
      contract,
      program,
      before,
    }),
    (subject(), any::<u32>()).prop_map(|(subject, until)| LifeEvent::Restored { subject, until }),
    (subject(), any::<u32>()).prop_map(|(subject, until)| LifeEvent::Extended { subject, until }),
  ]
}

// most transactions have none
fn lives() -> impl Strategy<Value = Vec<LifeEvent>> {
  let events = prop::collection::vec(life_event(), 1..5).prop_map(|mut events| {
    events.sort_unstable_by_key(LifeEvent::place);
    events.dedup_by_key(|event| event.place());
    events
  });
  prop_oneof![3 => Just(Vec::new()), 1 => events]
}

fn takes_part(row: &Row) -> bool {
  match row.kind {
    Kind::ChangeTrust | Kind::CreateContract | Kind::ContractCall => false,
    Kind::CreateAccount
    | Kind::Payment
    | Kind::PathPayment
    | Kind::Offer
    | Kind::AllowTrust
    | Kind::SetTrustLineFlags
    | Kind::AccountMerge
    | Kind::Inflation
    | Kind::CreateClaimableBalance
    | Kind::ClaimClaimableBalance
    | Kind::Clawback
    | Kind::PoolDeposit
    | Kind::PoolWithdraw
    | Kind::UploadCode
    | Kind::Extend
    | Kind::Restore
    | Kind::SetOptions
    | Kind::ManageData
    | Kind::BumpSequence
    | Kind::Sponsoring
    | Kind::Revoke => true,
  }
}

prop_compose! {
  fn row()(
    kind in prop_oneof![Just(Kind::ContractCall), prop::sample::select(Kind::ALL)],
    succeeded in any::<bool>(),
    operations in 1u32..101,
    source in account(),
    other in prop::option::of(address()),
    sent in side(),
    received in side(),
  ) -> Row {
    Row { succeeded, kind, operations, source, other, sent, received, function: None }
  }
}

prop_compose! {
  fn transaction()(
    hash in any::<[u8; 32]>(),
    inner_hash in prop::option::of(any::<[u8; 32]>()),
    fee in prop_oneof![0i64..1_000_000, any::<i64>()],
    always in prop::bool::weighted(0.4),
    mut row in row(),
    payer in account(),
    others in prop::collection::vec(address(), 0..3),
    mut contracts in uses(),
    arguments in prop::collection::vec(any::<u8>(), 0..90),
    mut lives in lives(),
  ) -> Transaction {
    let call = row.kind == Kind::ContractCall;
    let calls_an_account = call && matches!(row.other, Some(Address::Account(_)));
    if calls_an_account || !(call || row.kind == Kind::CreateContract) {
      contracts.clear();
    }
    if let Some(first) = contracts.first() {
      row.other = Some(Address::Contract(first.contract));
    }
    if call {
      row.function = Some(contracts.first().map_or(b"f".to_vec(), |first| first.function.clone()));
    }
    let mut accounts = BTreeSet::from([row.source, payer]);
    let listing = if always || !contracts.is_empty() || call {
      accounts.extend(others);
      accounts.extend(row.other.filter(|_| takes_part(&row)));
      Listing::Always
    } else {
      Listing::NewestOnly
    };
    accounts.retain(|address| !address.is_pool());
    if !row.succeeded {
      lives.clear();
    }
    Transaction {
      hash,
      inner_hash,
      fee,
      listing,
      row,
      accounts: accounts.into_iter().collect(),
      contracts,
      arguments: call.then_some(arguments),
      lives,
    }
  }
}

prop_compose! {
  fn movement()(
    kind in prop::sample::select(vec![
      MovementKind::Transfer,
      MovementKind::Mint,
      MovementKind::Burn,
      MovementKind::Clawback,
    ]),
    token in prop::sample::select(tokens()),
    from in prop::option::of(address()),
    to in prop::option::of(address()),
    amount in prop_oneof![0i128..9, any::<i128>()],
  ) -> Movement {
    Movement { kind, token, from, to, amount }
  }
}

prop_compose! {
  fn trade()(
    seller in address(),
    sold in prop::sample::select(tokens()),
    bought in prop::sample::select(tokens()),
    amounts in prop::array::uniform2(0i64..1_000_000),
  ) -> Claim {
    let [amount_sold, amount_bought] = amounts;
    Claim { seller, sold, amount_sold, bought, amount_bought }
  }
}

prop_compose! {
  pub fn tally()(
    count in prop_oneof![0u64..3, any::<u64>()],
    high in prop_oneof![Just(0i128), -5i128..5, any::<i128>()],
    low in prop_oneof![0u64..1000, any::<u64>()],
  ) -> Tally {
    let total = if count == 0 { Total::default() } else { Total { high, low } };
    Tally { count, total }
  }
}

prop_compose! {
  pub fn flow_sums()(
    received in tally(),
    mut sent in tally(),
    fees in tally(),
    passed_on in any::<bool>(),
  ) -> FlowSums {
    if passed_on && sent.count > 0 {
      sent.total = received.total;
    }
    FlowSums { received, sent, fees }
  }
}

prop_compose! {
  // one fee for each transaction
  fn sums()(
    fees in prop::collection::vec((account(), 0i128..1_000_000), 7..16),
    movements in prop::collection::vec(movement(), 0..4),
    trades in prop::collection::vec(trade(), 0..4),
    trusted in prop::sample::select(tokens()),
    trust_lines in 0u64..3,
  ) -> (Sums, Vec<(Holding, Flow)>) {
    let (mut sums, mut book) = (Sums::default(), Book::default());
    for (number, (payer, fee)) in fees.into_iter().enumerate() {
      sums.network.transactions[usize::from(number >= 7)] += 1;
      sums.network.fees.add(fee);
      book.count_fee(payer, fee);
    }
    for movement in &movements {
      sums.count_movement(movement);
      book.count_movement(movement);
    }
    trades.iter().for_each(|trade| sums.count_trade(trade));
    sums.network.accounts_created = trust_lines;
    sums.tokens.entry(trusted).or_default().trust_lines_added = trust_lines;
    (sums, book.close().0)
  }
}

/// Ledgers in a row. There are several per day, and several days.
pub fn ledgers() -> impl Strategy<Value = Vec<LedgerFacts>> {
  let ledger = (prop::collection::vec(transaction(), 0..150), sums());
  prop::collection::vec(ledger, 3..15).prop_map(|ledgers| {
    let ledgers = (0..)
      .zip(ledgers)
      .map(|(number, (transactions, (sums, flows)))| LedgerFacts {
        sequence: FIRST_LEDGER + number,
        hash: [1; 32],
        previous_hash: [1; 32],
        protocol: 20,
        close_time: 1_600_000_000 + u64::from(number) * 20_000,
        fee_pool: 5,
        total_coins: 6,
        inflation: None,
        transactions,
        sums,
        flows,
        differences: Vec::new(),
      });
    ledgers.collect()
  })
}

/// Always the same ledgers, with enough transactions for several blocks.
pub fn some_ledgers() -> Vec<LedgerFacts> {
  let mut runner = TestRunner::deterministic();
  loop {
    let ledgers = ledgers().new_tree(&mut runner).unwrap().current();
    let transactions = ledgers.iter().map(|ledger| ledger.transactions.len());
    if transactions.sum::<usize>() > 1200 {
      return ledgers;
    }
  }
}

/// A transaction that names nobody but its source.
pub fn transaction_of(source: Address, listing: Listing) -> Transaction {
  Transaction {
    hash: [1; 32],
    inner_hash: None,
    fee: 100,
    listing,
    row: Row {
      succeeded: listing == Listing::Always,
      kind: Kind::BumpSequence,
      operations: 1,
      source,
      other: None,
      sent: None,
      received: None,
      function: None,
    },
    accounts: vec![source],
    contracts: Vec::new(),
    arguments: None,
    lives: Vec::new(),
  }
}

/// As if nobody made a contract, changed one or let it live longer.
pub fn without_lives(ledger: &mut LedgerFacts) {
  for transaction in &mut ledger.transactions {
    transaction.lives.clear();
  }
}

/// Lets one account fail so often in some ledgers that a chunk with any of
/// them leaves transactions out.
pub fn with_failures(mut ledgers: Vec<LedgerFacts>) -> Vec<LedgerFacts> {
  let failure = transaction_of(Address::Account([0; 32]), Listing::NewestOnly);
  let (middle, last) = (ledgers.len() / 2, ledgers.len() - 1);
  for place in [0, middle, last] {
    let failures = std::iter::repeat_n(failure.clone(), 110);
    ledgers[place].transactions.extend(failures);
  }
  ledgers
}

pub fn chunk_of(ledgers: &[LedgerFacts]) -> Chunk {
  let mut chunk = Chunk::new(ledgers[0].sequence);
  for ledger in ledgers {
    chunk.add(ledger).unwrap();
  }
  chunk
}

/// Cuts ledgers into parts that follow each other. None of them is empty.
pub fn parts<'a>(
  ledgers: &'a [LedgerFacts],
  cuts: &[prop::sample::Index],
) -> Vec<&'a [LedgerFacts]> {
  let cuts = cuts.iter().map(|cut| cut.index(ledgers.len()));
  let ends: BTreeSet<usize> = cuts.chain([0, ledgers.len()]).collect();
  let ends = Vec::from_iter(ends);
  ends
    .windows(2)
    .map(|ends| &ledgers[ends[0]..ends[1]])
    .collect()
}

/// Stores every part as a segment.
pub fn store(folder: &Path, parts: &[&[LedgerFacts]], separate: bool) {
  let room = Room {
    folder: folder.to_owned(),
    keep_free: None,
  };
  let mut store = Store::open(room, separate).unwrap();
  for ledgers in parts {
    let [first, last] = [&ledgers[0], &ledgers[ledgers.len() - 1]].map(Link::from);
    store = store
      .add(chunk_of(ledgers), Segment::new(first, last))
      .unwrap();
  }
}

/// An index that is there already.
pub fn reopened(folder: &Path) -> Store {
  let room = Room {
    folder: folder.to_owned(),
    keep_free: None,
  };
  Store::open_shared(room).unwrap()
}
