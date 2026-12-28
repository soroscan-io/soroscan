use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, Instant};

use deadpool_postgres::Pool;
use jiff::Timestamp;
use serde_json::Value;
use stellar_xdr::{ReadXdr, ScVal, ScVec, VecM};

use crate::api::history::{History, LONGEST, text};
use crate::api::{CallOut, Mark, PageOut, Request};
use crate::args::{hex, to_json};
use crate::error::{Error, Result, ledger_error};
use crate::extract::moment;
use crate::history::current::Unanswered;
use crate::history::index::{CallSearch, FoundCalls, Index};
use crate::history::rows::Position;
use crate::history::unkept::{Ledgers, WholeCall};
use crate::lake::xdr_limits;
use crate::query::{Cursor, Filter, Page, StoredCall, deadline, transactions};
use crate::store::{as_stored, parse_json};

const DOWNLOAD: Duration = Duration::from_secs(8);

/// Where calls are that the history does not have yet.
pub trait Database: Sync {
  fn calls(
    &self,
    contract: [u8; 32],
    cursor: Option<Cursor>,
    limit: usize,
    filter: &Filter,
  ) -> impl Future<Output = Result<Page>> + Send;
}

impl Database for Pool {
  async fn calls(
    &self,
    contract: [u8; 32],
    cursor: Option<Cursor>,
    limit: usize,
    filter: &Filter,
  ) -> Result<Page> {
    transactions(self, contract, cursor, limit, filter).await
  }
}

#[derive(Debug)]
pub enum Failure {
  Database(Error),
  History(Unanswered),
}

impl From<Unanswered> for Failure {
  fn from(reason: Unanswered) -> Self {
    Self::History(reason)
  }
}

impl CallOut {
  fn stored(call: StoredCall) -> Self {
    Self {
      tx_hash: hex(&call.tx_hash),
      ledger: call.ledger,
      closed_at: call.closed_at,
      function: call.function,
      args: call.args,
      fee_charged: call.fee_charged.to_string(),
    }
  }

  fn indexed(call: &WholeCall) -> Result<Self> {
    Ok(Self {
      tx_hash: hex(&call.kept.hash),
      ledger: call.position.ledger,
      closed_at: moment(call.close_time)?,
      function: text(&call.function),
      args: arguments(&call.kept.arguments)?,
      fee_charged: call.kept.fee.to_string(),
    })
  }

  fn cursor(&self) -> String {
    format!("{}-{}", self.ledger, self.tx_hash)
  }
}

// the database has them as the event of the call tells them, which gives one
// argument alone without a list
fn arguments(xdr: &[u8]) -> Result<Value> {
  let values = VecM::<ScVal>::from_xdr(xdr, xdr_limits(xdr))?;
  let data = match values.as_slice() {
    [] => ScVal::Void,
    [only] => only.clone(),
    [..] => ScVal::Vec(Some(ScVec(values))),
  };
  let mut arguments = parse_json(&to_json(&data)?)?;
  as_stored(&mut arguments);
  Ok(arguments)
}

/// A page out of the database alone.
pub async fn stored_page(
  database: &impl Database,
  request: &Request,
  cursor: Option<Cursor>,
  filter: &Filter,
) -> std::result::Result<PageOut, Failure> {
  let limit = request.limit;
  // one extra row tells whether another page exists without a second query
  let wanted = limit.saturating_add(1);
  let page = database.calls(request.contract, cursor, wanted, filter);
  let mut page = page.await.map_err(Failure::Database)?;
  let more = page.transactions.len() > limit;
  page.transactions.truncate(limit);
  let transactions = page.transactions.into_iter().map(CallOut::stored);
  let transactions: Vec<CallOut> = transactions.collect();
  let next_cursor = match transactions.last() {
    Some(last) if more => Some(last.cursor()),
    Some(_) | None => page.continue_below.map(|ledger| format!("scan-{ledger}")),
  };
  Ok(PageOut {
    transactions,
    next_cursor,
  })
}

/// A page out of the history, and before that of what the database has of
/// later ledgers.
pub async fn page_of(
  database: &impl Database,
  history: &History<impl Ledgers>,
  request: &Request,
) -> std::result::Result<PageOut, Failure> {
  let index = history.current.index()?;
  let last_ledger = index.last_ledger();
  let source = Source {
    database,
    history,
    index,
    request,
  };
  let (mut page, before) = match request.mark {
    None => (source.later(None).await?, Position::END),
    Some(Mark::Database(cursor)) if cursor.ledger() > last_ledger => {
      (source.later(Some(cursor)).await?, Position::END)
    }
    Some(Mark::Database(Cursor::After { ledger, tx_hash })) => {
      let rest = source.rest_of(ledger, tx_hash).await?;
      (rest, Position { ledger, place: 0 })
    }
    Some(Mark::Database(Cursor::Scan(ledger))) => {
      (PageOut::default(), Position { ledger, place: 0 })
    }
    Some(Mark::History(Position { ledger, .. })) if ledger > last_ledger => {
      let tx_hash = [u8::MAX; 32]; // sorts above every call of the ledger
      let cursor = Cursor::After { ledger, tx_hash };
      (source.later(Some(cursor)).await?, Position::END)
    }
    Some(Mark::History(position)) => (PageOut::default(), position),
  };
  if page.next_cursor.is_none() {
    source.add_earlier(&mut page, before).await?;
  }
  Ok(page)
}

/// Everything that one page is made of.
struct Source<'a, D, L> {
  database: &'a D,
  history: &'a History<L>,
  index: Arc<Index>,
  request: &'a Request,
}

impl<D: Database, L: Ledgers> Source<'_, D, L> {
  async fn later(&self, cursor: Option<Cursor>) -> std::result::Result<PageOut, Failure> {
    let filter = &self.request.filter;
    let closed_at = moment(self.index.last_close_time()).map_err(Unanswered::Failed)?;
    if filter.to.is_some_and(|to| to <= closed_at) {
      return Ok(PageOut::default());
    }
    let filter = Filter {
      after: Some((self.index.last_ledger(), closed_at)),
      ..filter.clone()
    };
    stored_page(self.database, self.request, cursor, &filter).await
  }

  // What the database would give of a ledger after one of its calls, in its
  // order. So a walk gives every call once when the history overtakes it.
  async fn rest_of(
    &self,
    ledger: u32,
    tx_hash: [u8; 32],
  ) -> std::result::Result<PageOut, Unanswered> {
    let end = Position {
      ledger: ledger.saturating_add(1),
      place: 0,
    };
    let found = self.find(ledger, end, usize::MAX, LONGEST).await?;
    let count = found.calls.len();
    let mut calls = self.complete(found).await;
    if calls.len() < count {
      return Err(unreadable(ledger));
    }
    calls.retain(|call| call.kept.hash < tx_hash);
    calls.sort_unstable_by_key(|call| std::cmp::Reverse(call.kept.hash));
    let more = calls.len() > self.request.limit;
    calls.truncate(self.request.limit);
    let transactions = calls.iter().map(CallOut::indexed);
    let transactions: Vec<CallOut> = transactions.collect::<Result<_>>()?;
    let last = transactions.last().filter(|_| more);
    Ok(PageOut {
      next_cursor: last.map(CallOut::cursor),
      transactions,
    })
  }

  async fn add_earlier(
    &self,
    page: &mut PageOut,
    before: Position,
  ) -> std::result::Result<(), Unanswered> {
    let room = self.request.limit.saturating_sub(page.transactions.len());
    let one_more = room.saturating_add(1);
    let time = self.history.search;
    let mut found = self.find(0, before, one_more, time).await?;
    let more = found.calls.len() > room;
    found.calls.truncate(room);
    let stopped_before = found.stopped_before;
    let first = found.calls.first().map(|call| call.position.ledger);
    let count = found.calls.len();
    let calls = self.complete(found).await;
    page.next_cursor = if more || calls.len() < count {
      let last = calls.last().map(|call| call.position.to_string());
      let last = last.or_else(|| page.transactions.last().map(CallOut::cursor));
      // the same page again would not get any further
      Some(last.ok_or_else(|| unreadable(first.unwrap_or_default()))?)
    } else {
      stopped_before.map(|position| position.to_string())
    };
    for call in &calls {
      page.transactions.push(CallOut::indexed(call)?);
    }
    Ok(())
  }

  async fn find(
    &self,
    first_ledger: u32,
    before: Position,
    limit: usize,
    time: Duration,
  ) -> std::result::Result<FoundCalls, Unanswered> {
    let contract = self.request.contract;
    let filter = self.request.filter.clone();
    let find = move |index: &Index| {
      let ledgers = ledgers_within(index, &filter)?;
      let end = Position {
        ledger: ledgers.end,
        place: 0,
      };
      let search = CallSearch {
        contract,
        function: filter.function.map(String::into_bytes),
        first_ledger: ledgers.start.max(first_ledger),
        before: before.min(end),
      };
      index.calls(&search, limit, deadline(Instant::now(), time))
    };
    self.history.current.read(&self.index, find).await
  }

  async fn complete(&self, found: FoundCalls) -> Vec<WholeCall> {
    let contract = self.request.contract;
    let unkept = &self.history.unkept;
    unkept.complete(contract, found.calls, DOWNLOAD).await
  }
}

fn unreadable(ledger: u32) -> Unanswered {
  ledger_error(ledger, "cannot be read again at this moment").into()
}

// ledgers close at whole seconds
fn ledgers_within(index: &Index, filter: &Filter) -> Result<Range<u32>> {
  let start = match filter.from {
    Some(from) => {
      let has_fraction = from.subsec_nanosecond() > 0;
      index.first_since(seconds(from).saturating_add(has_fraction.into()))?
    }
    None => index.first_ledger(),
  };
  let end = match filter.to {
    Some(to) => index.first_since(seconds(to).saturating_add(1))?,
    None => index.last_ledger().saturating_add(1),
  };
  Ok(start..end)
}

fn seconds(time: Timestamp) -> u64 {
  u64::try_from(time.as_second()).unwrap_or(0) // no ledger is older than 1970
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::api::parse_request;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::model::Transaction;
  use crate::history::sample::{ledgers, parts, some_ledgers, store};
  use crate::history::unkept::Unkept;
  use crate::history::unkept::fake::Archive;
  use jiff::SignedDuration;
  use proptest::prelude::*;
  use serde_json::json;
  use std::collections::HashMap;
  use stellar_strkey::Contract;
  use stellar_xdr::{Limits, ScMapEntry, ScString, ScSymbol, WriteXdr};
  use tokio::runtime::{Builder, Runtime};

  fn list(values: Vec<ScVal>) -> ScVal {
    ScVal::Vec(Some(values.try_into().unwrap()))
  }

  // what contracts are called with, and what the database says then
  fn all_arguments() -> [(Vec<ScVal>, Value); 7] {
    let address_id = ScMapEntry {
      key: ScVal::Symbol(ScSymbol("$a".try_into().unwrap())),
      val: ScVal::U32(5),
    };
    let address_id = ScVal::Map(Some(vec![address_id].try_into().unwrap()));
    let text = ScVal::String(ScString("<b>\0".try_into().unwrap()));
    let numbers = list(vec![ScVal::U32(1), ScVal::U32(2)]);
    [
      (vec![], json!([null])),
      (vec![ScVal::U32(7)], json!([7])),
      (
        vec![ScVal::U64(u64::MAX), text],
        json!(["18446744073709551615", "<b>\u{fffd}"]),
      ),
      (vec![numbers.clone()], json!([1, 2])),
      (vec![numbers, ScVal::Void], json!([[1, 2], null])),
      (vec![address_id], json!([{"$a": "5"}])),
      (vec![list(vec![])], json!([])),
    ]
  }

  fn choice(transaction: &Transaction) -> usize {
    usize::from(transaction.hash[0]) % all_arguments().len()
  }

  fn with_arguments(mut ledgers: Vec<LedgerFacts>) -> Vec<LedgerFacts> {
    for ledger in &mut ledgers {
      for transaction in &mut ledger.transactions {
        if transaction.arguments.is_some() {
          let (values, _) = all_arguments()[choice(transaction)].clone();
          let values: VecM<ScVal> = values.try_into().unwrap();
          transaction.arguments = Some(values.to_xdr(Limits::none()).unwrap());
        }
      }
    }
    ledgers
  }

  // calls without arguments get a row, but nothing else is kept of them
  fn without_some(ledgers: &[LedgerFacts], every: usize) -> Vec<LedgerFacts> {
    let mut ledgers = ledgers.to_vec();
    let transactions = ledgers
      .iter_mut()
      .flat_map(|ledger| &mut ledger.transactions);
    for transaction in transactions.step_by(every) {
      transaction.arguments = None;
    }
    ledgers
  }

  fn closed_at(ledger: &LedgerFacts) -> Timestamp {
    Timestamp::from_second(ledger.close_time.try_into().unwrap()).unwrap()
  }

  // the calls of a ledger that a request asks for, the first one first
  fn calls_of<'a>(ledger: &'a LedgerFacts, request: &Request) -> Vec<&'a Transaction> {
    let filter = &request.filter;
    let at = closed_at(ledger);
    if filter.from.is_some_and(|from| at < from) || filter.to.is_some_and(|to| at > to) {
      return Vec::new();
    }
    let is_wanted = |transaction: &&Transaction| {
      transaction.called().is_some_and(|(contract, function)| {
        let name = filter.function.as_ref();
        contract == request.contract && name.is_none_or(|name| name.as_bytes() == function)
      })
    };
    ledger.transactions.iter().filter(is_wanted).collect()
  }

  fn json_of(ledger: &LedgerFacts, transaction: &Transaction) -> Value {
    let function = transaction.row.function.as_ref().unwrap();
    json!({
      "tx_hash": hex(&transaction.hash),
      "ledger": ledger.sequence,
      "closed_at": closed_at(ledger).to_string(),
      "function": String::from_utf8_lossy(function),
      "args": all_arguments()[choice(transaction)].1,
      "fee_charged": transaction.fee.to_string(),
    })
  }

  /// Answers as the database does, from ledgers.
  struct Stored {
    ledgers: Vec<LedgerFacts>,
    /// So many of them are searched for a function at a time.
    searched: usize,
  }

  impl Database for Stored {
    async fn calls(
      &self,
      contract: [u8; 32],
      cursor: Option<Cursor>,
      limit: usize,
      filter: &Filter,
    ) -> Result<Page> {
      let (last, closed) = filter.after.unwrap();
      assert_eq!(
        closed_at(&self.ledgers[usize::try_from(last - 64_000).unwrap()]),
        closed
      );
      let request = Request {
        contract,
        limit,
        filter: filter.clone(),
        mark: None,
      };
      let end = cursor.map_or(u32::MAX, |cursor| match cursor {
        Cursor::After { ledger, .. } => ledger + 1,
        Cursor::Scan(ledger) => ledger,
      });
      let is_wanted = |ledger: &&LedgerFacts| ledger.sequence > last && ledger.sequence < end;
      let ledgers = self.ledgers.iter().rev().filter(is_wanted);
      let mut page = Page::default();
      for (count, ledger) in ledgers.enumerate() {
        if page.transactions.len() >= limit {
          break;
        }
        if filter.function.is_some() && count >= self.searched {
          page.continue_below = Some(ledger.sequence + 1);
          break;
        }
        let mut calls = calls_of(ledger, &request);
        calls.sort_unstable_by_key(|call| std::cmp::Reverse(call.hash));
        if let Some(Cursor::After {
          ledger: at,
          tx_hash,
        }) = cursor
          && at == ledger.sequence
        {
          calls.retain(|call| call.hash < tx_hash);
        }
        page
          .transactions
          .extend(calls.into_iter().map(|call| StoredCall {
            ledger: ledger.sequence,
            tx_hash: call.hash,
            closed_at: closed_at(ledger),
            function: String::from_utf8_lossy(call.row.function.as_ref().unwrap()).into_owned(),
            args: all_arguments()[choice(call)].1.clone(),
            fee_charged: call.fee,
          }));
      }
      page.transactions.truncate(limit);
      Ok(page)
    }
  }

  // what makes answers harder
  #[derive(Debug, Clone)]
  struct Terms {
    unkept_every: usize,
    /// Ledgers that the archive gives only at the third try.
    failing: Vec<prop::sample::Index>,
    searched: usize,
    in_a_hurry: bool,
  }

  prop_compose! {
    fn terms()(
      unkept_every in 1usize..4,
      failing in prop::collection::vec(any::<prop::sample::Index>(), 0..4),
      searched in 1usize..5,
      in_a_hurry in any::<bool>(),
    ) -> Terms {
      Terms { unkept_every, failing, searched, in_a_hurry }
    }
  }

  struct World {
    ledgers: Vec<LedgerFacts>,
    // as the index has them, in parts that come one after the other
    parts: Vec<Vec<LedgerFacts>>,
    folder: Folder,
    database: Stored,
    history: History<Archive>,
    runtime: Runtime,
  }

  impl World {
    fn new(ledgers: Vec<LedgerFacts>, cuts: &[prop::sample::Index], terms: &Terms) -> Self {
      let ledgers = with_arguments(ledgers);
      let known = without_some(&ledgers, terms.unkept_every);
      let folder = Folder::create();
      let mut archive = Archive::new(&ledgers);
      let failing = terms.failing.iter().map(|at| at.get(&ledgers).sequence);
      archive.failures = failing.map(|ledger| (ledger, 2)).collect();
      let mut history = History::new(folder.path().to_owned(), archive);
      if terms.in_a_hurry {
        history.search = Duration::ZERO;
      }
      let mut world = Self {
        parts: parts(&known, cuts)
          .iter()
          .rev()
          .map(|part| part.to_vec())
          .collect(),
        database: Stored {
          ledgers: ledgers.clone(),
          searched: terms.searched,
        },
        history,
        folder,
        ledgers,
        runtime: Runtime::new().unwrap(),
      };
      world.grow();
      world
    }

    fn grow(&mut self) {
      if let Some(part) = self.parts.pop() {
        store(self.folder.path(), &[&part], false);
        self.runtime.block_on(self.history.current.renew()).unwrap();
      }
    }

    fn last_ledger(&self) -> u32 {
      self.history.current.index().unwrap().last_ledger()
    }

    // follows the cursors as a client does. The index grows after so many pages
    fn walk(&mut self, asked: &Asked, cursor: Option<String>, growth: usize) -> Vec<Value> {
      let mut found = Vec::new();
      let mut cursor = cursor;
      for step in 1.. {
        assert!(step < 5000, "it does not end: {asked:?} {cursor:?}");
        let request = asked.request(cursor.as_deref());
        let page = page_of(&self.database, &self.history, &request);
        match self.runtime.block_on(page) {
          Ok(page) => {
            assert!(page.transactions.len() <= asked.limit);
            let calls = page
              .transactions
              .iter()
              .map(|call| serde_json::to_value(call).unwrap());
            found.extend(calls);
            if page.next_cursor.is_none() {
              break;
            }
            assert_ne!(page.next_cursor, cursor);
            cursor = page.next_cursor;
          }
          Err(Failure::History(Unanswered::Failed(Error::Ledger { .. }))) => {} // asks again
          Err(error) => panic!("{error:?}"),
        }
        if step % growth == 0 {
          self.grow();
        }
      }
      found
    }
  }

  #[derive(Debug, Clone)]
  struct Asked {
    contract: [u8; 32],
    limit: usize,
    function: Option<&'static str>,
    from: Option<Timestamp>,
    to: Option<Timestamp>,
  }

  impl Asked {
    fn request(&self, cursor: Option<&str>) -> Request {
      let params = [
        ("limit", Some(self.limit.to_string())),
        ("function", self.function.map(str::to_owned)),
        ("from", self.from.map(|from| from.to_string())),
        ("to", self.to.map(|to| to.to_string())),
        ("cursor", cursor.map(str::to_owned)),
      ];
      let params: HashMap<String, String> = params
        .into_iter()
        .filter_map(|(name, value)| Some((name.to_owned(), value?)))
        .collect();
      parse_request(&Contract(self.contract).to_string(), &params).unwrap()
    }
  }

  prop_compose! {
    fn asked()(
      contract in 0u8..10,
      limit in 1usize..12,
      function in prop::option::of(prop::sample::select(vec!["swap", "never"])),
      from in prop::option::weighted(0.3, -10_000i64..320_000),
      to in prop::option::weighted(0.3, -10_000i64..320_000),
      milliseconds in prop::sample::select(vec![0i64, 0, 300]),
    ) -> Asked {
      // half of them are the moment in which a ledger closed
      let moment = |seconds: i64| {
        let seconds = if seconds % 2 == 0 { seconds / 20_000 * 20_000 } else { seconds };
        let start = Timestamp::from_second(1_600_000_000).unwrap();
        start + SignedDuration::from_secs(seconds) + SignedDuration::from_millis(milliseconds)
      };
      let (from, to) = (from.map(moment), to.map(moment));
      let to = to.filter(|to| from.is_none_or(|from| from <= *to));
      Asked { contract: [contract; 32], limit, function, from, to }
    }
  }

  struct Broken;

  impl Database for Broken {
    async fn calls(&self, _: [u8; 32], _: Option<Cursor>, _: usize, _: &Filter) -> Result<Page> {
      Err(Error::Unexpected("no database".to_owned()))
    }
  }

  #[test]
  fn the_database_is_asked_only_for_later_ledgers() {
    let terms = Terms {
      unkept_every: 2,
      failing: Vec::new(),
      searched: 9,
      in_a_hurry: false,
    };
    let world = World::new(some_ledgers(), &[], &terms);
    let last = world.last_ledger();
    let asks = |to: Option<Timestamp>, cursor: Option<String>| {
      let asked = Asked {
        contract: [0; 32],
        limit: 5,
        function: None,
        from: None,
        to,
      };
      let request = asked.request(cursor.as_deref());
      let page = page_of(&Broken, &world.history, &request);
      match world.runtime.block_on(page) {
        Ok(page) => {
          assert_eq!(page.transactions.len(), 5);
          false
        }
        Err(Failure::Database(_)) => true,
        Err(Failure::History(reason)) => panic!("{reason}"),
      }
    };
    let end = closed_at(world.ledgers.last().unwrap());
    assert!(!asks(Some(end), None));
    assert!(asks(Some(end + SignedDuration::from_millis(1)), None));
    assert!(asks(None, None));
    for (ledger, is_later) in [(last, false), (last + 1, true)] {
      for end in ["", "-0", &format!("-{}", "0".repeat(64))] {
        assert_eq!(asks(None, Some(format!("{ledger}{end}"))), is_later);
      }
    }
  }

  // each has only a call of the first contract
  fn ledgers_with_one_call(count: u32) -> Vec<LedgerFacts> {
    let ledgers = some_ledgers();
    let transactions = ledgers.iter().flat_map(|ledger| &ledger.transactions);
    let mut calls = transactions.filter(|transaction| {
      let called = transaction.called();
      called.is_some_and(|(contract, _)| contract == [0; 32])
    });
    let call = calls.next().unwrap();
    let ledger = |number| LedgerFacts {
      sequence: 64_000 + number,
      close_time: 1_600_000_000 + u64::from(number),
      transactions: vec![call.clone()],
      ..ledgers[0].clone()
    };
    (0..count).map(ledger).collect()
  }

  #[test]
  fn a_page_ends_after_eight_seconds_of_downloads() {
    let terms = Terms {
      unkept_every: 1,
      failing: Vec::new(),
      searched: 9,
      in_a_hurry: false,
    };
    let mut world = World::new(ledgers_with_one_call(40), &[], &terms);
    let mut archive = Archive::new(&world.ledgers);
    archive.delay = Duration::from_secs(3);
    world.history.unkept = Unkept::new(archive);
    let asked = Asked {
      contract: [0; 32],
      limit: 50,
      function: None,
      from: None,
      to: None,
    };
    let request = asked.request(None);
    let paused = Builder::new_current_thread()
      .enable_time()
      .start_paused(true)
      .build()
      .unwrap();
    paused.block_on(async {
      let start = tokio::time::Instant::now();
      let page = page_of(&world.database, &world.history, &request).await;
      let page = page.unwrap();
      assert_eq!(start.elapsed(), Duration::from_secs(8));
      assert_eq!(page.transactions.len(), 2 * 16);
      assert_eq!(page.next_cursor.unwrap(), "64008-0");
    });
  }

  type Calls<'a> = Vec<(&'a LedgerFacts, Vec<&'a Transaction>)>;

  // Every call once, the newest ledger first. Within a ledger they are in the
  // order of the index or in that of the database.
  fn check(found: Vec<Value>, wanted: &Calls<'_>) {
    let mut found = found.into_iter();
    for (ledger, calls) in wanted.iter().rev() {
      let group: Vec<Value> = found.by_ref().take(calls.len()).collect();
      let by_place = calls.iter().rev().map(|call| json_of(ledger, call));
      let mut by_hash = calls.clone();
      by_hash.sort_unstable_by_key(|call| std::cmp::Reverse(call.hash));
      let by_hash = by_hash.into_iter().map(|call| json_of(ledger, call));
      if group != by_place.clone().collect::<Vec<_>>() {
        assert_eq!(group, by_hash.collect::<Vec<_>>(), "{}", ledger.sequence);
      }
    }
    assert_eq!(found.next(), None);
  }

  fn wanted<'a>(ledgers: &'a [LedgerFacts], asked: &Asked) -> Calls<'a> {
    let request = asked.request(None);
    let calls = |ledger| (ledger, calls_of(ledger, &request));
    ledgers.iter().map(calls).collect()
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(24))]
    #[test]
    fn a_walk_gives_every_call_once_while_the_index_overtakes_it(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 1..5),
      terms in terms(),
      asked in prop::collection::vec(asked(), 20),
      growth in prop_oneof![1usize..30, Just(usize::MAX)],
    ) {
      let mut world = World::new(ledgers, &cuts, &terms);
      for asked in asked {
        let found = world.walk(&asked, None, growth);
        check(found, &wanted(&world.ledgers, &asked));
      }
    }

    #[test]
    fn a_cursor_from_before_goes_on_where_it_was(
      ledgers in ledgers(),
      cuts in prop::collection::vec(any::<prop::sample::Index>(), 1..3),
      terms in terms(),
      asked in prop::collection::vec((asked(), any::<[prop::sample::Index; 2]>()), 20),
      grows in any::<bool>(),
    ) {
      let mut world = World::new(ledgers, &cuts, &terms);
      for (asked, [ledger, call]) in asked {
        let at = ledger.get(&world.ledgers).clone();
        let sequence = at.sequence;
        // also one that no transaction has
        let place = call.index(at.transactions.len() + 1);
        let hash = at.transactions.get(place).map_or([5; 32], |call| call.hash);
        let is_later = sequence > world.last_ledger();
        type Rest = Box<dyn Fn(usize, [u8; 32]) -> bool>;
        let mut cursors: Vec<(String, Rest)> = vec![
          (format!("{sequence}-{}", hex(&hash)), Box::new(move |_, call| call < hash)),
          (format!("{sequence}-{place}"), Box::new(move |at, _| is_later || at < place)),
          (sequence.to_string(), Box::new(|_, _| false)),
        ];
        if asked.function.is_some() {
          cursors.push((format!("scan-{sequence}"), Box::new(|_, _| false)));
        }
        for (cursor, is_left) in cursors {
          let found = world.walk(&asked, Some(cursor), usize::MAX);
          let mut wanted = wanted(&world.ledgers, &asked);
          wanted.retain(|(ledger, _)| ledger.sequence <= sequence);
          let (ledger, calls) = wanted.last_mut().unwrap();
          let mut places = (0..).zip(&ledger.transactions);
          calls.retain(|call| {
            let (place, _) = places.find(|(_, other)| other == call).unwrap();
            is_left(place, call.hash)
          });
          check(found, &wanted);
        }
        if grows {
          world.grow();
        }
      }
    }
  }
}
