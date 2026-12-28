use foldhash::HashMap;
use stellar_xdr::{
  DiagnosticEvent, HostFunction, InflationResult, InvokeContractArgs, LedgerCloseMeta,
  LedgerEntryChange, LedgerEntryChanges, LedgerEntryData, LedgerKey, Limits, OperationBody,
  OperationResult, OperationResultTr, TransactionMeta, TransactionMetaV4, TransactionResultPair,
  TransactionResultResult, TrustLineAsset, WriteXdr,
};

use crate::error::{Error, Result, ledger_error};
use crate::extract::{is_success, operation_results, transactions};
use crate::history::book::{Book, Difference, Holding};
use crate::history::claims::{Claim, claims};
use crate::history::entries::life_events;
use crate::history::envelope::{Envelope, envelopes};
use crate::history::events::{fee, function_call, movement};
use crate::history::flows::Flow;
use crate::history::model::{Address, ContractUse, Kind, Listing, Row, Token, Transaction};
use crate::history::operation::{Deed, Outcome, Step, add_named, deed};
use crate::history::sums::Sums;
use crate::network::Network;
use crate::verify::{header_entry, verify};

// a later protocol could add something that would go unseen, so its first
// ledger stops the run until somebody has looked at it
const NEWEST_PROTOCOL: u32 = 30;

/// Checks a ledger against its header. Returns its hash.
pub fn verify_known(sequence: u32, meta: &LedgerCloseMeta) -> Result<[u8; 32]> {
  let hash = verify(sequence, meta, None)?;
  let protocol = header_entry(meta).header.ledger_version;
  if protocol > NEWEST_PROTOCOL {
    let reason = format!("protocol {protocol} is not known");
    return Err(ledger_error(sequence, reason));
  }
  Ok(hash)
}

/// Everything the index keeps of one ledger that passed its checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerFacts {
  pub sequence: u32,
  pub hash: [u8; 32],
  pub previous_hash: [u8; 32],
  pub protocol: u32,
  pub close_time: u64,
  pub fee_pool: i64,
  pub total_coins: i64,
  /// What inflation paid out, when it ran in this ledger.
  pub inflation: Option<i64>,
  /// By their place in the ledger.
  pub transactions: Vec<Transaction>,
  pub sums: Sums,
  pub flows: Vec<(Holding, Flow)>,
  /// Balances whose change is not what the events and fees tell.
  pub differences: Vec<Difference>,
}

impl LedgerFacts {
  pub fn read(sequence: u32, meta: &LedgerCloseMeta) -> Result<Self> {
    let hash = verify_known(sequence, meta)?;
    let header = &header_entry(meta).header;
    let mut facts = Self {
      sequence,
      hash,
      previous_hash: header.previous_ledger_hash.0,
      protocol: header.ledger_version,
      close_time: header.scp_value.close_time.0,
      fee_pool: header.fee_pool,
      total_coins: header.total_coins,
      inflation: None,
      transactions: Vec::new(),
      sums: Sums::default(),
      flows: Vec::new(),
      differences: Vec::new(),
    };
    let mut book = Book::default();
    facts.add_transactions(meta, &mut book)?;
    for changes in changes_around(meta) {
      book.count_changes(changes);
    }
    (facts.flows, facts.differences) = book.close();
    Ok(facts)
  }

  /// A difference is no reason to stop, but somebody has to look at it.
  pub fn log_differences(&self) {
    for difference in &self.differences {
      eprintln!("history: ledger {}: {difference}", self.sequence);
    }
  }

  // the results stand in the order of execution, the envelopes in another one
  fn add_transactions(&mut self, meta: &LedgerCloseMeta, book: &mut Book) -> Result<()> {
    let sequence = self.sequence;
    let mut waiting = HashMap::default();
    for envelope in envelopes(meta) {
      let envelope = Envelope::open(Network::Mainnet, envelope)?;
      waiting.insert(envelope.hash, envelope);
    }
    for (place, (pair, meta)) in transactions(meta).into_iter().enumerate() {
      let envelope = waiting
        .remove(&pair.transaction_hash.0)
        .ok_or_else(|| ledger_error(sequence, format!("result {place} has no transaction")))?;
      let transaction = self
        .transaction(&envelope, pair, meta, book)
        .map_err(|error| ledger_error(sequence, format!("transaction {place}: {error}")))?;
      self.transactions.push(transaction);
    }
    if !waiting.is_empty() {
      return Err(ledger_error(sequence, "a transaction has no result"));
    }
    Ok(())
  }

  fn transaction(
    &mut self,
    envelope: &Envelope<'_>,
    pair: &TransactionResultPair,
    meta: &TransactionMeta,
    book: &mut Book,
  ) -> Result<Transaction> {
    let TransactionMeta::V4(meta) = meta else {
      let reason = format!("meta {} lacks the events of its operations", meta.name());
      return Err(Error::Unexpected(reason));
    };
    let succeeded = is_success(&pair.result.result);
    let steps = steps(envelope, &pair.result.result, meta)?;
    let fee = fee(&meta.events)?;
    self.count(&steps, succeeded, fee)?;
    book.count_fee(envelope.fee_payer, fee.into());
    count_effects(&steps, meta, book);

    let deeds = steps.iter().map(deed).collect::<Result<Vec<_>>>()?;
    let main = deeds.iter().position(Deed::has_token).unwrap_or(0);
    let (Some(step), Some(deed)) = (steps.get(main), deeds.get(main)) else {
      return Err(Error::Unexpected("it has no operations".to_owned()));
    };
    let call = steps.iter().find_map(|step| called(step.body));
    let idle = deeds
      .iter()
      .all(|deed| deed.kind == Kind::Offer && !deed.has_token());
    let listing = if call.is_some() || (succeeded && !idle) {
      Listing::Always
    } else {
      Listing::NewestOnly
    };
    let contracts = match listing {
      Listing::Always => contract_uses(deed, call, succeeded, &meta.diagnostic_events)?,
      Listing::NewestOnly => Vec::new(),
    };
    Ok(Transaction {
      hash: envelope.hash,
      inner_hash: envelope.inner_hash,
      fee,
      listing,
      row: Row {
        succeeded,
        kind: deed.kind,
        operations: u32::try_from(steps.len()).unwrap_or(u32::MAX),
        source: step.source,
        other: deed.other,
        sent: deed.sent,
        received: deed.received,
        function: call.map(|call| call.function_name.0.to_vec()),
      },
      accounts: participants(envelope, &steps, listing),
      contracts,
      arguments: call
        .map(|call| call.args.to_xdr(Limits::none()))
        .transpose()?,
      lives: life_events(self.sequence, &steps, envelope.footprint)?,
    })
  }

  fn count(&mut self, steps: &[Step<'_>], succeeded: bool, fee: i64) -> Result<()> {
    let network = &mut self.sums.network;
    network.fees.add(fee.into());
    count_one(&mut network.transactions, succeeded);
    for step in steps {
      let number = usize::try_from(i32::from(step.body.discriminant())).unwrap_or(usize::MAX);
      let counts = network
        .operations
        .get_mut(number)
        .ok_or_else(|| Error::Unexpected(format!("operation {number} is not known")))?;
      count_one(counts, succeeded);
    }
    for outcome in steps.iter().filter_map(|step| step.outcome.as_ref()) {
      self.count_outcome(outcome);
    }
    Ok(())
  }

  fn count_outcome(&mut self, outcome: &Outcome<'_>) {
    if let OperationResultTr::Inflation(InflationResult::Success(payouts)) = outcome.result {
      let paid = payouts.iter().map(|payout| payout.amount);
      let paid = paid.fold(self.inflation.unwrap_or(0), i64::saturating_add);
      self.inflation = Some(paid);
    }
    for movement in &outcome.movements {
      self.sums.count_movement(movement);
    }
    let claims = claims(outcome.result).iter().map(Claim::from);
    for trade in claims.filter(Claim::is_trade) {
      self.sums.count_trade(&trade);
    }
    for change in outcome.changes {
      self.count_change(change);
    }
  }

  fn count_change(&mut self, change: &LedgerEntryChange) {
    let network = &mut self.sums.network;
    match change {
      LedgerEntryChange::Created(entry) => {
        if let LedgerEntryData::Account(_) = &entry.data {
          network.accounts_created = network.accounts_created.saturating_add(1);
        }
        if let LedgerEntryData::Trustline(line) = &entry.data
          && let Some(token) = trusted_token(&line.asset)
        {
          let token = self.sums.tokens.entry(token).or_default();
          token.trust_lines_added = token.trust_lines_added.saturating_add(1);
        }
      }
      LedgerEntryChange::Removed(key) => {
        if let LedgerKey::Account(_) = key {
          network.accounts_removed = network.accounts_removed.saturating_add(1);
        }
        if let LedgerKey::Trustline(line) = key
          && let Some(token) = trusted_token(&line.asset)
        {
          let token = self.sums.tokens.entry(token).or_default();
          token.trust_lines_removed = token.trust_lines_removed.saturating_add(1);
        }
      }
      LedgerEntryChange::Updated(_)
      | LedgerEntryChange::State(_)
      | LedgerEntryChange::Restored(_) => {}
    }
  }
}

// what fees and upgrades changed, which stands outside of the transactions
fn changes_around(meta: &LedgerCloseMeta) -> Vec<&LedgerEntryChanges> {
  let (mut changes, upgrades): (Vec<&LedgerEntryChanges>, _) = match meta {
    LedgerCloseMeta::V0(meta) => {
      let transactions = meta.tx_processing.iter();
      let fees = transactions.map(|transaction| &transaction.fee_processing);
      (fees.collect(), &meta.upgrades_processing)
    }
    LedgerCloseMeta::V1(meta) => {
      let transactions = meta.tx_processing.iter();
      let fees = transactions.map(|transaction| &transaction.fee_processing);
      (fees.collect(), &meta.upgrades_processing)
    }
    LedgerCloseMeta::V2(meta) => {
      let transactions = meta.tx_processing.iter();
      let fees = transactions.flat_map(|transaction| {
        let refund = &transaction.post_tx_apply_fee_processing;
        [&transaction.fee_processing, refund]
      });
      (fees.collect(), &meta.upgrades_processing)
    }
  };
  changes.extend(upgrades.iter().map(|upgrade| &upgrade.changes));
  changes
}

fn count_effects(steps: &[Step<'_>], meta: &TransactionMetaV4, book: &mut Book) {
  for outcome in steps.iter().filter_map(|step| step.outcome.as_ref()) {
    for movement in &outcome.movements {
      book.count_movement(movement);
    }
  }
  book.count_changes(&meta.tx_changes_before);
  for operation in meta.operations.iter() {
    book.count_changes(&operation.changes);
  }
  book.count_changes(&meta.tx_changes_after);
}

fn count_one(pair: &mut [u64; 2], succeeded: bool) {
  let [successful, failed] = pair;
  let counter = if succeeded { successful } else { failed };
  *counter = counter.saturating_add(1);
}

// a share of a pool is not a token
fn trusted_token(asset: &TrustLineAsset) -> Option<Token> {
  match asset {
    TrustLineAsset::CreditAlphanum4(asset) => Some(asset.into()),
    TrustLineAsset::CreditAlphanum12(asset) => Some(asset.into()),
    TrustLineAsset::Native | TrustLineAsset::PoolShare(_) => None,
  }
}

fn steps<'a>(
  envelope: &Envelope<'a>,
  result: &'a TransactionResultResult,
  meta: &'a TransactionMetaV4,
) -> Result<Vec<Step<'a>>> {
  let step = |operation: &'a stellar_xdr::Operation, outcome| Step {
    source: operation
      .source_account
      .as_ref()
      .map_or(envelope.source, Address::from),
    body: &operation.body,
    outcome,
  };
  if !is_success(result) {
    return Ok(
      envelope
        .operations
        .iter()
        .map(|operation| step(operation, None))
        .collect(),
    );
  }
  let results = operation_results(result);
  let count = envelope.operations.len();
  if results.len() != count || meta.operations.len() != count {
    let reason = "its operations, results and changes differ in number";
    return Err(Error::Unexpected(reason.to_owned()));
  }
  let mut steps = Vec::with_capacity(count);
  for ((operation, result), effects) in envelope
    .operations
    .iter()
    .zip(results)
    .zip(meta.operations.iter())
  {
    let OperationResult::OpInner(result) = result else {
      let reason = "a successful operation has no result";
      return Err(Error::Unexpected(reason.to_owned()));
    };
    let movements = effects
      .events
      .iter()
      .filter_map(|event| movement(event).transpose());
    let outcome = Outcome {
      result,
      changes: &effects.changes.0,
      movements: movements.collect::<Result<_>>()?,
    };
    steps.push(step(operation, Some(outcome)));
  }
  Ok(steps)
}

fn called(body: &OperationBody) -> Option<&InvokeContractArgs> {
  if let OperationBody::InvokeHostFunction(op) = body
    && let HostFunction::InvokeContract(call) = &op.host_function
  {
    return Some(call);
  }
  None
}

// A call that failed before its contract started has no event, so what it asked
// for stands in for it, and so does a new contract that ran nothing. A call that
// succeeded has one; without it the calls inside could be missing as well.
fn contract_uses(
  deed: &Deed,
  call: Option<&InvokeContractArgs>,
  succeeded: bool,
  events: &[DiagnosticEvent],
) -> Result<Vec<ContractUse>> {
  let mut uses: Vec<ContractUse> = Vec::new();
  for (contract, function) in events.iter().filter_map(function_call) {
    if !uses.iter().any(|used| used.contract == contract) {
      uses.push(ContractUse {
        contract,
        function: function.to_vec(),
        direct: uses.is_empty(),
      });
    }
  }
  let asked_for = deed.other.and_then(|other| match other {
    Address::Contract(contract) => Some(ContractUse {
      contract,
      function: call.map_or_else(Vec::new, |call| call.function_name.0.to_vec()),
      direct: call.is_some(),
    }),
    Address::Account(_) | Address::Pool(_) => None,
  });
  let started = !uses.is_empty() && uses.first() == asked_for.as_ref();
  if succeeded && call.is_some() && !started {
    let reason = "a call that succeeded has no event of its start";
    return Err(Error::Unexpected(reason.to_owned()));
  }
  if uses.is_empty() {
    uses.extend(asked_for);
  }
  Ok(uses)
}

fn participants(envelope: &Envelope<'_>, steps: &[Step<'_>], listing: Listing) -> Vec<Address> {
  let mut accounts = vec![envelope.fee_payer, envelope.source];
  accounts.extend(steps.iter().map(|step| step.source));
  if listing == Listing::Always {
    for step in steps {
      add_named(step.body, &mut accounts);
      if let Some(outcome) = &step.outcome {
        add_affected(outcome, &mut accounts);
      }
    }
  }
  accounts.retain(|address| !address.is_pool());
  accounts.sort_unstable();
  accounts.dedup();
  accounts
}

fn add_affected(outcome: &Outcome<'_>, accounts: &mut Vec<Address>) {
  accounts.extend(
    claims(outcome.result)
      .iter()
      .map(|atom| Claim::from(atom).seller),
  );
  if let OperationResultTr::Inflation(InflationResult::Success(payouts)) = outcome.result {
    accounts.extend(
      payouts
        .iter()
        .map(|payout| Address::from(&payout.destination)),
    );
  }
  for movement in &outcome.movements {
    accounts.extend(movement.from.iter().chain(&movement.to));
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use stellar_xdr::{
    AccountEntry, LedgerCloseMetaV0, LedgerCloseMetaV1, LedgerCloseMetaV2, LedgerEntry,
    OperationMetaV2, TransactionResultMeta, TransactionResultMetaV1, UpgradeEntryMeta,
  };

  // the balance of an account grows by this much
  fn growth(by: i64) -> LedgerEntryChanges {
    let entry = |balance| LedgerEntry {
      data: LedgerEntryData::Account(AccountEntry {
        balance,
        ..AccountEntry::default()
      }),
      ..LedgerEntry::default()
    };
    let changes = vec![
      LedgerEntryChange::State(entry(5)),
      LedgerEntryChange::Updated(entry(by + 5)),
    ];
    LedgerEntryChanges(changes.try_into().unwrap())
  }

  // what a book without any event finds in the entries
  fn shown(count: impl FnOnce(&mut Book)) -> String {
    let mut book = Book::default();
    count(&mut book);
    let (_, differences) = book.close();
    assert_eq!(differences.len(), 1);
    differences[0].shown.to_string()
  }

  #[test]
  fn changes_count_wherever_a_ledger_has_them() {
    let upgrade = || UpgradeEntryMeta {
      changes: growth(100),
      ..UpgradeEntryMeta::default()
    };
    let transaction = || TransactionResultMeta {
      fee_processing: growth(1),
      ..TransactionResultMeta::default()
    };
    let first = LedgerCloseMeta::V0(LedgerCloseMetaV0 {
      tx_processing: vec![transaction()].try_into().unwrap(),
      upgrades_processing: vec![upgrade()].try_into().unwrap(),
      ..LedgerCloseMetaV0::default()
    });
    let second = LedgerCloseMeta::V1(LedgerCloseMetaV1 {
      tx_processing: vec![transaction()].try_into().unwrap(),
      upgrades_processing: vec![upgrade()].try_into().unwrap(),
      ..LedgerCloseMetaV1::default()
    });
    let with_refund = TransactionResultMetaV1 {
      fee_processing: growth(1),
      post_tx_apply_fee_processing: growth(10),
      ..TransactionResultMetaV1::default()
    };
    let third = LedgerCloseMeta::V2(LedgerCloseMetaV2 {
      tx_processing: vec![with_refund].try_into().unwrap(),
      upgrades_processing: vec![upgrade()].try_into().unwrap(),
      ..LedgerCloseMetaV2::default()
    });
    for (meta, wanted) in [(first, "101"), (second, "101"), (third, "111")] {
      let around = |book: &mut Book| {
        for changes in changes_around(&meta) {
          book.count_changes(changes);
        }
      };
      assert_eq!(shown(around), wanted);
    }

    let operation = |by| OperationMetaV2 {
      changes: growth(by),
      ..OperationMetaV2::default()
    };
    let effects = TransactionMetaV4 {
      tx_changes_before: growth(1),
      operations: vec![operation(10), operation(100)].try_into().unwrap(),
      tx_changes_after: growth(1000),
      ..TransactionMetaV4::default()
    };
    let within = |book: &mut Book| count_effects(&[], &effects, book);
    assert_eq!(shown(within), "1111");
  }
}
