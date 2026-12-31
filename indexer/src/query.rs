use std::time::{Duration, Instant};

use deadpool_postgres::{Object, Pool, Transaction};
use jiff::{SignedDuration, Timestamp};
use serde_json::Value;
use tokio_postgres::Row as DbRow;
use tokio_postgres::error::SqlState;
use tokio_postgres::types::ToSql;

use crate::error::{Error, Result};
use crate::run::FIRST_CONTRACT_LEDGER;
use crate::store::{FORGOTTEN, Lease, WORKER, bytes32, checkpoint, parse_json, unpack};

// a function-filtered page first tries the streaming plan, which is fast
// whenever the function occurs recently but must read the whole history when
// it does not; past this deadline the windowed scan takes over
const FAST_PATH_LIMIT: Duration = Duration::from_secs(2);

// no single request may hold a connection longer than this
pub(crate) const REQUEST_LIMIT: Duration = Duration::from_secs(25);

// what the windowed scan may read for one request. Each window decompresses only
// its own slice, which still takes seconds when it has to come from the disk
const WINDOW_LEDGERS: i64 = 30_000;
const WINDOWS_PER_PAGE: usize = 4;
const WINDOWS_LIMIT: Duration = Duration::from_secs(5);

// a page is looked for in this many days first. The table has a piece for every
// week, and asking all of them takes far longer than asking two
const NEAREST: SignedDuration = SignedDuration::from_hours(8 * 24);

// how far from a moment a call may be to tell which ledger closed at it
const NEARBY: SignedDuration = SignedDuration::from_mins(10);

const COLUMNS: &str =
  "ct.ledger, ct.tx_hash, ct.ledger_closed_at, f.name, ct.args::text, ct.fee_charged";

#[derive(Debug, Clone, PartialEq)]
pub struct StoredCall {
  pub ledger: u32,
  pub tx_hash: [u8; 32],
  pub closed_at: Timestamp,
  pub function: String,
  pub args: Value,
  pub fee_charged: i64,
}

/// Pins a page boundary to an exact row. One ledger can hold more rows than a
/// page, so the ledger alone would skip the rest of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cursor {
  After {
    ledger: u32,
    tx_hash: [u8; 32],
  },
  /// Continues a windowed scan strictly below this ledger.
  Scan(u32),
}

impl Cursor {
  pub fn ledger(&self) -> u32 {
    let (Self::After { ledger, .. } | Self::Scan(ledger)) = self;
    *ledger
  }
}

#[derive(Debug, Clone, Default)]
pub struct Filter {
  pub function: Option<String>,
  pub from: Option<Timestamp>,
  pub to: Option<Timestamp>,
  /// Only later ledgers than this one, which closed at this time.
  pub after: Option<(u32, Timestamp)>,
}

impl Filter {
  // the table is cut by time, so the time tells which parts can be left out
  fn with_time_of_after(&self) -> Self {
    let closed_at = self.after.map(|(_, closed_at)| closed_at);
    Self {
      from: self.from.max(closed_at),
      ..self.clone()
    }
  }
}

/// A page shorter than the limit can still carry `continue_below`: the scan
/// ran out of budget, not history.
#[derive(Debug, Default, PartialEq)]
pub struct Page {
  pub transactions: Vec<StoredCall>,
  pub continue_below: Option<u32>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct LedgerStats {
  pub invocations: i64,
  pub contracts: i64,
  pub functions: i64,
  /// Zeros in an indexed ledger mean real silence, otherwise nothing yet.
  pub indexed: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Freshness {
  pub last_ledger: u32,
  pub closed_at: Timestamp,
}

struct Query<'a> {
  sql: String,
  params: Vec<&'a (dyn ToSql + Sync)>,
}

impl<'a> Query<'a> {
  fn new(sql: impl Into<String>) -> Self {
    Self {
      sql: sql.into(),
      params: Vec::new(),
    }
  }

  // appends `before $n after`
  fn bind(&mut self, before: &str, value: &'a (dyn ToSql + Sync), after: &str) -> &mut Self {
    self.params.push(value);
    self
      .sql
      .push_str(&format!("{before}${}{after}", self.params.len()));
    self
  }
}

// the calls of a contract are stored in the order of their ledgers, so a filter
// by time alone reads every newer call first, which can be millions
#[derive(Debug, Clone, Copy, Default)]
struct Ledgers {
  first: Option<i64>,
  last: Option<i64>,
}

// one request: its connection, its deadline and the rows it looks for
struct Scan<'a> {
  transaction: Transaction<'a>,
  deadline: Instant,
  contract: i32,
  function: Option<i32>,
  filter: &'a Filter,
  ledgers: Ledgers,
}

impl Scan<'_> {
  async fn rows(&self, query: &Query<'_>) -> Result<Vec<DbRow>> {
    limit_time(&self.transaction, self.deadline).await?;
    Ok(self.transaction.query(&query.sql, &query.params).await?)
  }

  fn filtered<'q>(&'q self, filter: &'q Filter, query: &mut Query<'q>) {
    if let Some(function) = &self.function {
      query.bind(" AND ct.function = ", function, "::int");
    }
    self.within_time(filter, query);
  }

  fn within_time<'q>(&'q self, filter: &'q Filter, query: &mut Query<'q>) {
    if let Some(from) = &filter.from {
      query.bind(" AND ct.ledger_closed_at >= ", from, "");
    }
    if let Some(to) = &filter.to {
      query.bind(" AND ct.ledger_closed_at <= ", to, "");
    }
    if let Some(first) = &self.ledgers.first {
      query.bind(" AND ct.ledger >= ", first, "::bigint");
    }
    if let Some(last) = &self.ledgers.last {
      query.bind(" AND ct.ledger <= ", last, "::bigint");
    }
  }

  fn select(&self) -> Query<'_> {
    let mut query = Query::new(format!(
      "SELECT {COLUMNS} FROM contract_transactions ct JOIN functions f ON f.id = ct.function"
    ));
    query.bind(" WHERE ct.contract_id = ", &self.contract, "::int");
    query
  }

  // when a ledger closed, if it holds a call in the time that is asked for
  async fn closing_time(&self, filter: &Filter, ledger: i64) -> Result<Option<Timestamp>> {
    let mut query = Query::new("SELECT ct.ledger_closed_at FROM contract_transactions ct");
    query.bind(" WHERE ct.contract_id = ", &self.contract, "::int");
    query.bind(" AND ct.ledger = ", &ledger, "::bigint");
    self.within_time(filter, &mut query);
    query.sql.push_str(" LIMIT 1");
    let rows = self.rows(&query).await?;
    rows.first().map(|row| Ok(row.try_get(0)?)).transpose()
  }

  // a page out of the days right before it when they hold all of it, else out of
  // everything. Ledgers close in their order, so no newer call can be missing
  async fn newest(&self, before: Option<(u32, [u8; 32])>, limit: usize) -> Result<Vec<DbRow>> {
    let mut filter = self.filter.clone();
    if let Some((ledger, _)) = before
      && let Some(closed_at) = self.closing_time(&filter, ledger.into()).await?
    {
      filter.to = Some(closed_at);
    }
    let now = Timestamp::now();
    let end = filter.to.map_or(now, |to| to.min(now));
    let start = end.saturating_sub(NEAREST).unwrap_or(Timestamp::MIN);
    if filter.from.is_none_or(|from| from < start) {
      let nearest = Filter {
        from: Some(start),
        ..filter.clone()
      };
      let rows = self.by_ledgers(&nearest, before, limit).await?;
      if rows.len() >= limit {
        return Ok(rows);
      }
    }
    let rows = self.by_ledgers(&filter, before, limit).await?;
    if rows.len() < limit {
      self.check_nothing_is_missing().await?;
    }
    Ok(rows)
  }

  // Every deleted call is older than the stored ones, so a full page lacks none.
  // Has to come after the page was read, or a deletion in between goes unseen.
  async fn check_nothing_is_missing(&self) -> Result<()> {
    let Some(upto) = checkpoint(&self.transaction, FORGOTTEN).await? else {
      return Ok(());
    };
    if self.filter.after.is_some_and(|(ledger, _)| ledger >= upto) {
      return Ok(());
    }
    // the counts stay when their calls go
    let mut query = Query::new(
      "SELECT 1 FROM contract_hours WHERE hour < (
         SELECT min(range_start) FROM timescaledb_information.chunks
         WHERE hypertable_schema = current_schema() AND hypertable_name = 'contract_transactions'
       )",
    );
    query.bind(" AND contract_id = ", &self.contract, "::int");
    if let Some(function) = &self.function {
      query.bind(" AND function = ", function, "::int");
    }
    if let Some(from) = &self.filter.from {
      query.bind(" AND last_called_at >= ", from, "");
    }
    if let Some(to) = &self.filter.to {
      query.bind(" AND first_called_at <= ", to, "");
    }
    query.sql.push_str(" LIMIT 1");
    if self.rows(&query).await?.is_empty() {
      return Ok(());
    }
    Err(Error::Forgotten(upto))
  }

  // a page made of pieces that each prune by ledger: the rest of the cursor's
  // own ledger first, then whole ledgers below it. One query ordered by
  // (ledger, tx_hash) cannot stream from the compressed chunks, whose order
  // covers the ledger alone
  async fn by_ledgers(
    &self,
    filter: &Filter,
    before: Option<(u32, [u8; 32])>,
    limit: usize,
  ) -> Result<Vec<DbRow>> {
    let mut out = Vec::new();
    let mut below = i64::MAX; // no cursor: every real ledger is below this
    if let Some((ledger, hash)) = before {
      below = i64::from(ledger);
      let hash = hash.as_slice();
      let rest = to_i64(limit);
      let mut query = self.select();
      query.bind(" AND ct.ledger = ", &below, "::bigint");
      query.bind(" AND ct.tx_hash < ", &hash, "::bytea");
      self.filtered(filter, &mut query);
      query.bind(" ORDER BY ct.tx_hash DESC LIMIT ", &rest, "::bigint");
      out = self.rows(&query).await?;
    }
    let missing = to_i64(limit.saturating_sub(out.len()));
    if missing == 0 {
      return Ok(out);
    }
    // for a busy contract the planner prefers to hash its whole history, when
    // reading the newest ledgers in order can stop after one page
    self
      .transaction
      .batch_execute("SET LOCAL enable_hashagg = off")
      .await?;
    let mut query = Query::new("SELECT DISTINCT ct.ledger FROM contract_transactions ct");
    query.bind(" WHERE ct.contract_id = ", &self.contract, "::int");
    query.bind(" AND ct.ledger < ", &below, "::bigint");
    self.filtered(filter, &mut query);
    query.bind(" ORDER BY ct.ledger DESC LIMIT ", &missing, "::bigint");
    let ledgers = self
      .rows(&query)
      .await?
      .iter()
      .map(|row| Ok(i64::from(row.try_get::<_, i32>(0)?)))
      .collect::<Result<Vec<i64>>>()?;
    let (Some(newest), Some(oldest)) = (ledgers.first(), ledgers.last()) else {
      return Ok(out);
    };
    let between = Filter {
      from: self.closing_time(filter, *oldest).await?,
      to: self.closing_time(filter, *newest).await?,
      ..Filter::default()
    };
    let mut query = self.select();
    query.bind(" AND ct.ledger = ANY(", &ledgers, "::bigint[])");
    self.filtered(&between, &mut query);
    query.bind(
      " ORDER BY ct.ledger DESC, ct.tx_hash DESC LIMIT ",
      &missing,
      "::bigint",
    );
    out.extend(self.rows(&query).await?);
    Ok(out)
  }

  // walks fixed ledger windows downward, so a function too rare for the
  // streaming plan still makes steady progress
  async fn by_windows(
    &self,
    cursor: Option<Cursor>,
    limit: usize,
  ) -> Result<(Vec<DbRow>, Option<u32>)> {
    let stop = deadline(Instant::now(), WINDOWS_LIMIT);
    let Some(floor) = self.edge("ASC").await? else {
      return Ok((Vec::new(), None));
    };
    let mut boundary = None;
    let mut high = match cursor {
      Some(Cursor::Scan(ledger)) => i64::from(ledger),
      Some(Cursor::After { ledger, tx_hash }) => {
        boundary = Some((i64::from(ledger), tx_hash));
        i64::from(ledger).saturating_add(1) // this ledger still owes rows below the hash
      }
      // windows above the real history would use up the budget on nothing
      None => match self.edge("DESC").await? {
        Some(ceiling) => ceiling.saturating_add(1),
        None => return Ok((Vec::new(), None)),
      },
    };
    let mut out: Vec<DbRow> = Vec::new();
    for _ in 0..WINDOWS_PER_PAGE {
      if high <= floor || out.len() >= limit {
        break;
      }
      let low = high.saturating_sub(WINDOW_LEDGERS).max(floor);
      let missing = to_i64(limit.saturating_sub(out.len()));
      let boundary = boundary.take();
      let hash = boundary.map(|(_, hash)| hash.to_vec());
      let mut query = self.select();
      query.bind(" AND ct.ledger >= ", &low, "::bigint");
      query.bind(" AND ct.ledger < ", &high, "::bigint");
      self.filtered(self.filter, &mut query);
      if let (Some((ledger, _)), Some(hash)) = (&boundary, &hash) {
        query.bind(" AND (ct.ledger < ", ledger, "::bigint");
        query.bind(" OR ct.tx_hash < ", hash, "::bytea)");
      }
      query.bind(
        " ORDER BY ct.ledger DESC, ct.tx_hash DESC LIMIT ",
        &missing,
        "::bigint",
      );
      out.extend(self.rows(&query).await?);
      high = low;
      if Instant::now() >= stop {
        break;
      }
    }
    let more = out.len() < limit && high > floor;
    let continue_below = more.then(|| u32::try_from(high).ok()).flatten();
    Ok((out, continue_below))
  }

  // the oldest or newest ledger of the contract inside the time that is asked for
  async fn edge(&self, order: &str) -> Result<Option<i64>> {
    let mut query = Query::new("SELECT ct.ledger FROM contract_transactions ct");
    query.bind(" WHERE ct.contract_id = ", &self.contract, "::int");
    self.within_time(self.filter, &mut query);
    query
      .sql
      .push_str(&format!(" ORDER BY ct.ledger {order} LIMIT 1"));
    let rows = self.rows(&query).await?;
    rows
      .first()
      .map(|row| Ok(i64::from(row.try_get::<_, i32>(0)?)))
      .transpose()
  }
}

/// Up to `limit` calls of a contract, newest first, ordered by ledger and then
/// by transaction hash. An unknown contract or function yields no rows.
pub async fn transactions(
  pool: &Pool,
  contract: [u8; 32],
  cursor: Option<Cursor>,
  limit: usize,
  filter: &Filter,
) -> Result<Page> {
  transactions_within(pool, contract, cursor, limit, filter, FAST_PATH_LIMIT).await
}

/// Like `transactions`, with the time a function filter gets before the
/// windowed scan takes over; zero goes straight to the scan.
pub async fn transactions_within(
  pool: &Pool,
  contract: [u8; 32],
  cursor: Option<Cursor>,
  limit: usize,
  filter: &Filter,
  fast_path_limit: Duration,
) -> Result<Page> {
  let mut lease = Lease::new(pool).await?;
  let page = read_page(
    lease.client()?,
    contract,
    cursor,
    limit,
    filter,
    fast_path_limit,
  )
  .await;
  lease.release();
  page
}

async fn read_page(
  client: &mut Object,
  contract: [u8; 32],
  cursor: Option<Cursor>,
  limit: usize,
  filter: &Filter,
  fast_path_limit: Duration,
) -> Result<Page> {
  let start = Instant::now();
  let end = deadline(start, REQUEST_LIMIT);
  let id = "SELECT id::int FROM contracts WHERE contract_id = $1";
  let Some(contract) = client.query_opt(id, &[&contract.as_slice()]).await? else {
    return Ok(Page::default());
  };
  let contract = contract.try_get(0)?;
  let mut function = None;
  if let Some(name) = &filter.function {
    let id = "SELECT id::int FROM functions WHERE name = $1";
    let Some(row) = client.query_opt(id, &[name]).await? else {
      return Ok(Page::default());
    };
    function = Some(row.try_get(0)?);
  }
  let ledgers = ledgers_within(client, end, filter).await?;
  let filter = &filter.with_time_of_after();

  let before = match cursor {
    Some(Cursor::After { ledger, tx_hash }) => Some((ledger, tx_hash)),
    Some(Cursor::Scan(_)) | None => None,
  };
  let scanning = matches!(cursor, Some(Cursor::Scan(_)));
  let skips_fast_path = function.is_some() && fast_path_limit.is_zero();
  if !scanning && !skips_fast_path {
    let scan = Scan {
      transaction: client.transaction().await?,
      deadline: if function.is_some() {
        deadline(start, fast_path_limit)
      } else {
        end
      },
      contract,
      function,
      filter,
      ledgers,
    };
    match scan.newest(before, limit).await {
      Ok(rows) => return page(&scan.transaction, end, &rows, None).await,
      Err(error) if function.is_some() && ran_out_of_time(&error) => {}
      Err(error) => return Err(error),
    }
  }
  let scan = Scan {
    transaction: client.transaction().await?,
    deadline: end,
    contract,
    function,
    filter,
    ledgers,
  };
  let (rows, continue_below) = scan.by_windows(cursor, limit).await?;
  if rows.len() < limit && continue_below.is_none() {
    scan.check_nothing_is_missing().await?;
  }
  page(&scan.transaction, end, &rows, continue_below).await
}

// no ledger in the time that is asked for lies outside. A side stays open when
// nobody called a contract near its moment
async fn ledgers_within(client: &mut Object, end: Instant, filter: &Filter) -> Result<Ledgers> {
  let after = filter.after.map(|(ledger, _)| i64::from(ledger));
  let mut ledgers = Ledgers {
    first: after.map(|ledger| ledger.saturating_add(1)),
    last: None,
  };
  if filter.from.is_none() && filter.to.is_none() {
    return Ok(ledgers);
  }
  let transaction = client.transaction().await?;
  limit_time(&transaction, end).await?;
  // calls lie in the order of time, so to read them in sequence until one fits
  // can take the whole table
  transaction
    .batch_execute("SET LOCAL enable_seqscan = off")
    .await?;
  // ledgers close at least a second apart, so between two moments there are
  // never more of them than seconds
  if let Some(from) = filter.from {
    let until = from.saturating_add(NEARBY).unwrap_or(Timestamp::MAX);
    let first = call_between(&transaction, from, until)
      .await?
      .map(|(ledger, at)| ledger.saturating_sub(at.duration_since(from).as_secs()));
    ledgers.first = ledgers.first.max(first);
  }
  if let Some(to) = filter.to {
    let since = to.saturating_sub(NEARBY).unwrap_or(Timestamp::MIN);
    ledgers.last = call_between(&transaction, since, to)
      .await?
      .map(|(ledger, at)| ledger.saturating_add(to.duration_since(at).as_secs()));
  }
  Ok(ledgers)
}

async fn call_between(
  transaction: &Transaction<'_>,
  from: Timestamp,
  to: Timestamp,
) -> Result<Option<(i64, Timestamp)>> {
  let sql = "SELECT ledger, ledger_closed_at FROM contract_transactions
    WHERE ledger_closed_at BETWEEN $1 AND $2 LIMIT 1";
  let row = transaction.query_opt(sql, &[&from, &to]).await?;
  row
    .map(|row| Ok((i64::from(row.try_get::<_, i32>(0)?), row.try_get(1)?)))
    .transpose()
}

pub(crate) fn deadline(start: Instant, limit: Duration) -> Instant {
  start.checked_add(limit).unwrap_or(start)
}

fn ran_out_of_time(error: &Error) -> bool {
  matches!(error, Error::Database(error) if error.code() == Some(&SqlState::QUERY_CANCELED))
}

fn to_i64(count: usize) -> i64 {
  i64::try_from(count).unwrap_or(i64::MAX)
}

pub(crate) async fn limit_time(transaction: &Transaction<'_>, end: Instant) -> Result<()> {
  let left = end.saturating_duration_since(Instant::now());
  let left = left.as_millis().max(1); // zero would mean no limit at all
  let sql = format!("SET LOCAL statement_timeout = {left}");
  Ok(transaction.batch_execute(&sql).await?)
}

async fn page(
  transaction: &Transaction<'_>,
  end: Instant,
  rows: &[DbRow],
  continue_below: Option<u32>,
) -> Result<Page> {
  let mut args = Vec::with_capacity(rows.len());
  let mut transactions = Vec::with_capacity(rows.len());
  for row in rows {
    let text: Option<String> = row.try_get(4)?;
    args.push(text.map_or(Ok(Value::Null), |text| parse_json(&text))?);
    transactions.push(StoredCall {
      ledger: ledger_of(row)?,
      tx_hash: bytes32(row.try_get(1)?)?,
      closed_at: row.try_get(2)?,
      function: row.try_get(3)?,
      args: Value::Null,
      fee_charged: row.try_get(5)?,
    });
  }
  limit_time(transaction, end).await?; // the rows may have used up a shorter limit
  unpack(transaction, &mut args).await?;
  for (transaction, args) in transactions.iter_mut().zip(args) {
    transaction.args = args;
  }
  Ok(Page {
    transactions,
    continue_below,
  })
}

pub(crate) fn ledger_of(row: &DbRow) -> Result<u32> {
  let ledger: i32 = row.try_get(0)?;
  u32::try_from(ledger).map_err(|_| Error::Usage(format!("stored ledger is {ledger}")))
}

pub async fn ledger_stats(pool: &Pool, sequence: u32) -> Result<LedgerStats> {
  let mut lease = Lease::new(pool).await?;
  let stats = read_ledger_stats(lease.client()?, sequence).await;
  lease.release();
  stats
}

async fn read_ledger_stats(client: &mut Object, sequence: u32) -> Result<LedgerStats> {
  let transaction = client.transaction().await?;
  limit_time(&transaction, deadline(Instant::now(), REQUEST_LIMIT)).await?;
  let row = transaction
    .query_one(
      "SELECT count(*), count(DISTINCT contract_id), count(DISTINCT function),
              EXISTS (SELECT 1 FROM checkpoints WHERE name = $2 AND last_ledger >= $1::bigint)
       FROM contract_transactions WHERE ledger = $1::bigint",
      &[&i64::from(sequence), &WORKER],
    )
    .await?;
  // read last, or a deletion in between goes unseen
  if let Some(upto) = checkpoint(&transaction, FORGOTTEN).await?
    && (FIRST_CONTRACT_LEDGER..=upto).contains(&sequence)
  {
    return Err(Error::Forgotten(upto));
  }
  Ok(LedgerStats {
    invocations: row.try_get(0)?,
    contracts: row.try_get(1)?,
    functions: row.try_get(2)?,
    indexed: row.try_get(3)?,
  })
}

/// The newest ledger with a contract call, up to where the index is complete:
/// calls stored beyond a gap do not make it fresh. On pubnet nearly every
/// ledger has a call, so the close time shows how far behind the index is.
pub async fn freshness(pool: &Pool) -> Result<Option<Freshness>> {
  let mut lease = Lease::new(pool).await?;
  let fresh = read_freshness(lease.client()?).await;
  lease.release();
  fresh
}

async fn read_freshness(client: &mut Object) -> Result<Option<Freshness>> {
  let transaction = client.transaction().await?;
  let end = deadline(Instant::now(), REQUEST_LIMIT);
  limit_time(&transaction, end).await?;
  let sql = "SELECT last_ledger FROM checkpoints WHERE name = $1";
  let Some(row) = transaction.query_opt(sql, &[&WORKER]).await? else {
    return Ok(None);
  };
  let complete: i64 = row.try_get(0)?;
  let mut found = newest(&transaction, None).await?;
  // only the close time has an index. Ledgers close at least a second apart,
  // so each step can go back that far without passing the ledger looked for,
  // and the time falls with every step
  while let Some(fresh) = &found {
    let beyond = i64::from(fresh.last_ledger).saturating_sub(complete);
    if beyond <= 0 {
      break;
    }
    let step = SignedDuration::from_secs(beyond.saturating_sub(1));
    let before = fresh
      .closed_at
      .saturating_sub(step)
      .unwrap_or(Timestamp::MIN);
    limit_time(&transaction, end).await?;
    found = newest(&transaction, Some(before)).await?;
  }
  Ok(found)
}

async fn newest(
  transaction: &Transaction<'_>,
  before: Option<Timestamp>,
) -> Result<Option<Freshness>> {
  let mut query = Query::new("SELECT ledger, ledger_closed_at FROM contract_transactions");
  if let Some(before) = &before {
    query.bind(" WHERE ledger_closed_at < ", before, "");
  }
  query
    .sql
    .push_str(" ORDER BY ledger_closed_at DESC LIMIT 1");
  let row = transaction.query_opt(&query.sql, &query.params).await?;
  row
    .map(|row| {
      Ok(Freshness {
        last_ledger: ledger_of(&row)?,
        closed_at: row.try_get(1)?,
      })
    })
    .transpose()
}
