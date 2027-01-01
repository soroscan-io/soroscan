use std::collections::{BTreeSet, HashMap};
use std::hash::Hash;
use std::time::Duration;

use deadpool_postgres::{
  GenericClient, Manager, ManagerConfig, Object, Pool, RecyclingMethod, Runtime, Transaction,
};
use jiff::Timestamp;
use serde_json::{Map, Value};
use tokio::runtime::Handle;
use tokio_postgres::types::{FromSqlOwned, ToSql};
use tokio_postgres::{Config, NoTls};

use crate::args::to_json;
use crate::error::{Error, Result, ledger_error};
use crate::remote::CheckedLedger;

// the names stay as they were first recorded, so existing databases skip them
const MIGRATIONS: [(&str, &str); 7] = [
  ("0001_init.sql", include_str!("../migrations/0001_init.sql")),
  (
    "0002_contract_hours.sql",
    include_str!("../migrations/0002_contract_hours.sql"),
  ),
  (
    "0003_post_quantum.sql",
    include_str!("../migrations/0003_post_quantum.sql"),
  ),
  (
    "0004_fees_and_times.sql",
    include_str!("../migrations/0004_fees_and_times.sql"),
  ),
  (
    "0005_contract_figures.sql",
    include_str!("../migrations/0005_contract_figures.sql"),
  ),
  (
    "0006_token_prices.sql",
    include_str!("../migrations/0006_token_prices.sql"),
  ),
  (
    "0007_named_contracts.sql",
    include_str!("../migrations/0007_named_contracts.sql"),
  ),
];

const MIGRATION_LOCK: i64 = 7_640_891; // any number no other program locks

/// The checkpoint that says up to which ledger the index is complete.
pub const WORKER: &str = "worker";

/// The checkpoint that says up to which ledger calls were deleted.
pub const FORGOTTEN: &str = "forgotten";

const PLACEHOLDER: &str = "$a";

// a full pool should refuse new work before clients give up waiting
const POOL_PATIENCE: Duration = Duration::from_secs(10);

/// One contract call as the database keeps it.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
  pub contract: [u8; 32],
  pub tx_hash: [u8; 32],
  pub ledger: u32,
  pub closed_at: Timestamp,
  pub function: String,
  pub args: Value,
  pub fee_charged: i64,
}

/// What a saved batch completes.
#[derive(Debug, Clone, Copy)]
pub enum Progress {
  /// Every ledger up to this one, read in order.
  Follow(u32),
  /// Every ledger of a backfill from its start up to `upto`.
  Backfill { range: Range, upto: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Range {
  pub start: u32,
  pub end: u32,
}

impl Range {
  pub fn checkpoint(&self) -> String {
    format!("backfill:{}-{}", self.start, self.end)
  }
}

pub fn connect(database_url: &str) -> Result<Pool> {
  let config: Config = without_pool_options(database_url).parse()?;
  let manager = Manager::from_config(
    config,
    NoTls,
    ManagerConfig {
      recycling_method: RecyclingMethod::Verified,
    },
  );
  Pool::builder(manager)
    .max_size(8)
    .runtime(Runtime::Tokio1)
    .wait_timeout(Some(POOL_PATIENCE))
    .create_timeout(Some(POOL_PATIENCE))
    .recycle_timeout(Some(POOL_PATIENCE))
    .build()
    .map_err(|error| Error::Usage(format!("database pool: {error}")))
}

// "pool_max_conns" and its like belong to another client library, which reads
// the same address
fn without_pool_options(database_url: &str) -> String {
  let Some((server, options)) = database_url.split_once('?') else {
    return database_url.to_owned();
  };
  let kept: Vec<&str> = options
    .split('&')
    .filter(|option| !option.starts_with("pool_"))
    .collect();
  format!("{server}?{}", kept.join("&"))
}

/// A connection for work that may be dropped halfway, such as a request whose
/// client leaves. Its running query is then cancelled, and the connection is
/// closed instead of returned, so the cancel cannot reach the next user.
pub struct Lease {
  object: Option<Object>,
}

impl Lease {
  pub async fn new(pool: &Pool) -> Result<Self> {
    Ok(Self {
      object: Some(pool.get().await?),
    })
  }

  pub fn client(&mut self) -> Result<&mut Object> {
    let gone = || Error::Usage("the connection was already returned".to_owned());
    self.object.as_mut().ok_or_else(gone)
  }

  /// Returns the connection once no query runs on it.
  pub fn release(mut self) {
    drop(self.object.take());
  }
}

impl Drop for Lease {
  fn drop(&mut self) {
    let (Some(object), Ok(runtime)) = (self.object.take(), Handle::try_current()) else {
      return;
    };
    let client = Object::take(object);
    runtime.spawn(async move {
      let cancel = client.cancel_token();
      let _ = tokio::time::timeout(POOL_PATIENCE, cancel.cancel_query(NoTls)).await;
      drop(client);
    });
  }
}

#[derive(Clone)]
pub struct Store {
  pool: Pool,
}

impl Store {
  pub fn new(pool: Pool) -> Self {
    Self { pool }
  }

  pub fn pool(&self) -> &Pool {
    &self.pool
  }

  /// Applies the migrations this database has not recorded yet. A second
  /// program that starts at the same moment waits for the first.
  pub async fn migrate(&self) -> Result<()> {
    let mut client = self.pool.get().await?;
    let transaction = client.transaction().await?;
    transaction
      .execute("SELECT pg_advisory_xact_lock($1)", &[&MIGRATION_LOCK])
      .await?;
    transaction
      .batch_execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
      )
      .await?;
    for (name, sql) in MIGRATIONS {
      let recorded = transaction
        .query_opt("SELECT 1 FROM schema_migrations WHERE name = $1", &[&name])
        .await?;
      if recorded.is_none() {
        eprintln!("migrate: applying {name}");
        transaction.batch_execute(sql).await?;
        transaction
          .execute("INSERT INTO schema_migrations (name) VALUES ($1)", &[&name])
          .await?;
      }
    }
    transaction.commit().await?;
    Ok(())
  }

  /// Stores the calls and the progress they complete in one transaction.
  /// Saving the same ledgers again changes nothing, unless their calls were
  /// deleted since, which is an error.
  pub async fn save(&self, rows: &[Row], progress: Progress) -> Result<()> {
    let mut client = self.pool.get().await?;
    let transaction = client.transaction().await?;
    insert_rows(&transaction, rows).await?;
    let last = match progress {
      Progress::Follow(ledger) => {
        advance(&transaction, WORKER, ledger).await?;
        ledger
      }
      Progress::Backfill { range, upto } => {
        advance(&transaction, &range.checkpoint(), upto).await?;
        join_backfills(&transaction).await?;
        upto
      }
    };
    let first = rows.iter().map(|row| row.ledger).fold(last, u32::min);
    // a deletion waits for this transaction once it has written a checkpoint,
    // so what is read after that stays true until the commit
    if let Some(upto) = checkpoint(&transaction, FORGOTTEN).await?
      && first <= upto
    {
      return Err(Error::StoredBefore {
        ledger: first,
        upto,
      });
    }
    transaction.commit().await?;
    Ok(())
  }

  /// The last ledger recorded under `name`, None before the first one.
  pub async fn checkpoint(&self, name: &str) -> Result<Option<u32>> {
    checkpoint(&self.pool.get().await?, name).await
  }
}

pub(crate) async fn checkpoint(client: &impl GenericClient, name: &str) -> Result<Option<u32>> {
  let sql = "SELECT last_ledger FROM checkpoints WHERE name = $1";
  let row = client.query_opt(sql, &[&name]).await?;
  row
    .map(|row| {
      let ledger: i64 = row.try_get(0)?;
      u32::try_from(ledger).map_err(|_| Error::Usage(format!("checkpoint {name} holds {ledger}")))
    })
    .transpose()
}

/// Moves a checkpoint forward, never back.
pub(crate) async fn advance(client: &impl GenericClient, name: &str, ledger: u32) -> Result<()> {
  let sql = "INSERT INTO checkpoints (name, last_ledger) VALUES ($1, $2)
    ON CONFLICT (name) DO UPDATE SET last_ledger = GREATEST(checkpoints.last_ledger, EXCLUDED.last_ledger), updated_at = now()";
  client.execute(sql, &[&name, &i64::from(ledger)]).await?;
  Ok(())
}

// moves the worker over every backfill that touches it without a gap. Each
// pass moves it forward or ends the loop, and the ranges are finite
async fn join_backfills(transaction: &Transaction<'_>) -> Result<()> {
  // two backfills that finish together must not both read the old worker
  transaction
    .execute(
      "SELECT 1 FROM checkpoints WHERE name = $1 FOR UPDATE",
      &[&WORKER],
    )
    .await?;
  loop {
    let moved = transaction
      .execute(
        "UPDATE checkpoints w SET last_ledger = r.reached, updated_at = now()
         FROM (
           SELECT max(b.last_ledger) AS reached
           FROM checkpoints b, checkpoints w
           WHERE w.name = $1
             AND b.name ~ '^backfill:[0-9]{1,10}-[0-9]{1,10}$'
             AND split_part(substr(b.name, 10), '-', 1)::bigint <= w.last_ledger + 1
             AND b.last_ledger > w.last_ledger
         ) r
         WHERE w.name = $1 AND r.reached IS NOT NULL",
        &[&WORKER],
      )
      .await?;
    if moved == 0 {
      return Ok(());
    }
  }
}

async fn insert_rows(transaction: &Transaction<'_>, rows: &[Row]) -> Result<()> {
  if rows.is_empty() {
    return Ok(());
  }
  let mut addresses = BTreeSet::new();
  for row in rows {
    collect_addresses(&row.args, &mut addresses);
  }
  let contracts = rows.iter().map(|row| row.contract.to_vec()).collect();
  let functions = rows.iter().map(|row| row.function.clone()).collect();
  let contracts = resolve(transaction, "contracts", "contract_id", "bytea", contracts).await?;
  let functions = resolve(transaction, "functions", "name", "text", functions).await?;
  let addresses = resolve(transaction, "arg_addresses", "address", "text", addresses).await?;

  let mut contract_ids = Vec::with_capacity(rows.len());
  let mut function_ids = Vec::with_capacity(rows.len());
  let mut ledgers = Vec::with_capacity(rows.len());
  let mut args = Vec::with_capacity(rows.len());
  for row in rows {
    contract_ids.push(id_of(&contracts, row.contract.as_slice(), row.ledger)?);
    function_ids.push(id_of(&functions, row.function.as_str(), row.ledger)?);
    ledgers
      .push(i32::try_from(row.ledger).map_err(|_| ledger_error(row.ledger, "too large to store"))?);
    let mut value = row.args.clone();
    as_stored(&mut value);
    args.push(pack(&value, &addresses, row.ledger)?.to_string());
  }
  let hashes: Vec<&[u8]> = rows.iter().map(|row| row.tx_hash.as_slice()).collect();
  let closed: Vec<Timestamp> = rows.iter().map(|row| row.closed_at).collect();
  let fees: Vec<i64> = rows.iter().map(|row| row.fee_charged).collect();
  // a call that was stored before is not returned, so it is not counted again.
  // Both orders are the same for every writer, so two of them cannot deadlock
  transaction
    .execute(
      "WITH stored AS (
         INSERT INTO contract_transactions (contract_id, tx_hash, ledger, ledger_closed_at, function, args, fee_charged)
         SELECT c, h, l, t, f, a::jsonb, fee
         FROM unnest($1::int[], $2::bytea[], $3::int[], $4::timestamptz[], $5::int[], $6::text[], $7::bigint[]) AS r(c, h, l, t, f, a, fee)
         ORDER BY t, h
         ON CONFLICT (tx_hash, ledger_closed_at) DO NOTHING
         RETURNING ledger_closed_at, contract_id, function, fee_charged
       )
       INSERT INTO contract_hours AS counted
         (hour, contract_id, function, calls, fees, first_called_at, last_called_at)
       SELECT date_bin('1 hour', ledger_closed_at, 'epoch'), contract_id, function,
         count(*), sum(fee_charged), min(ledger_closed_at), max(ledger_closed_at)
       FROM stored
       GROUP BY 1, 2, 3
       ORDER BY 1, 2, 3
       ON CONFLICT (hour, contract_id, function) DO UPDATE SET
         calls = counted.calls + EXCLUDED.calls,
         fees = counted.fees + EXCLUDED.fees,
         first_called_at = least(counted.first_called_at, EXCLUDED.first_called_at),
         last_called_at = greatest(counted.last_called_at, EXCLUDED.last_called_at)",
      &[&contract_ids, &hashes, &ledgers, &closed, &function_ids, &args, &fees],
    )
    .await?;
  Ok(())
}

// known values are looked up first, because an insert that hits a conflict
// still uses up an id. The sorted order keeps two writers from deadlocking
async fn resolve<T>(
  transaction: &Transaction<'_>,
  table: &str,
  column: &str,
  kind: &str,
  wanted: BTreeSet<T>,
) -> Result<HashMap<T, i32>>
where
  T: Ord + Hash + ToSql + FromSqlOwned + Sync,
{
  let wanted: Vec<T> = wanted.into_iter().collect();
  let select = format!("SELECT {column}, id::int FROM {table} WHERE {column} = ANY($1::{kind}[])");
  let mut known = ids(transaction, &select, &wanted).await?;
  let missing: Vec<T> = wanted
    .into_iter()
    .filter(|value| !known.contains_key(value))
    .collect();
  if missing.is_empty() {
    return Ok(known);
  }
  transaction
    .execute(
      &format!("INSERT INTO {table} ({column}) SELECT unnest($1::{kind}[]) ON CONFLICT DO NOTHING"),
      &[&missing],
    )
    .await?;
  known.extend(ids(transaction, &select, &missing).await?);
  Ok(known)
}

async fn ids<T>(
  transaction: &Transaction<'_>,
  select: &str,
  values: &Vec<T>,
) -> Result<HashMap<T, i32>>
where
  T: Eq + Hash + ToSql + FromSqlOwned + Sync,
{
  let mut out = HashMap::with_capacity(values.len());
  for row in transaction.query(select, &[values]).await? {
    out.insert(row.try_get(0)?, row.try_get(1)?);
  }
  Ok(out)
}

fn id_of<K, Q>(ids: &HashMap<K, i32>, key: &Q, ledger: u32) -> Result<i32>
where
  K: std::borrow::Borrow<Q> + Eq + Hash,
  Q: Eq + Hash + ?Sized,
{
  ids
    .get(key)
    .copied()
    .ok_or_else(|| ledger_error(ledger, "a stored name has no id"))
}

/// The rows of one ledger, with arguments in the shape the database keeps.
pub fn rows_of(ledger: &CheckedLedger) -> Result<Vec<Row>> {
  let closed_at = ledger.found.closed_at()?;
  let mut rows = Vec::with_capacity(ledger.found.calls.len());
  for call in &ledger.found.calls {
    let function = String::from_utf8(call.function.clone())
      .map_err(|_| ledger_error(ledger.sequence, "function name is not text"))?;
    rows.push(Row {
      contract: call.contract,
      tx_hash: call.tx_hash,
      ledger: ledger.sequence,
      closed_at,
      function,
      args: parse_json(&to_json(&call.args)?)?,
      fee_charged: call.fee_charged,
    });
  }
  Ok(rows)
}

/// Parses without the usual depth limit: ledger decoding already bounds how
/// deep a value can nest, and a refused value would stop the index.
pub fn parse_json(text: &str) -> Result<Value> {
  let mut deserializer = serde_json::Deserializer::from_str(text);
  deserializer.disable_recursion_limit();
  Ok(serde::Deserialize::deserialize(&mut deserializer)?)
}

fn is_address(text: &str) -> bool {
  text.len() == 56
    && text.starts_with(['G', 'C'])
    && text
      .bytes()
      .all(|byte| byte.is_ascii_uppercase() || (b'2'..=b'7').contains(&byte))
}

fn collect_addresses(value: &Value, out: &mut BTreeSet<String>) {
  match value {
    Value::String(text) if is_address(text) => {
      out.insert(text.clone());
    }
    Value::Array(items) => items.iter().for_each(|item| collect_addresses(item, out)),
    Value::Object(fields) => fields
      .values()
      .for_each(|field| collect_addresses(field, out)),
    Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
  }
}

/// Rewrites every map that looks like an address id, which a contract is free
/// to pass: read back, it would show an address nobody sent.
pub fn as_stored(value: &mut Value) {
  if let Some(number) = placeholder_number(value) {
    let text = Value::String(number.to_string());
    *value = Value::Object(Map::from_iter([(PLACEHOLDER.to_owned(), text)]));
    return;
  }
  match value {
    Value::Array(items) => items.iter_mut().for_each(as_stored),
    Value::Object(fields) => fields.values_mut().for_each(as_stored),
    Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
  }
}

// replaces each address with its short id
fn pack(value: &Value, ids: &HashMap<String, i32>, ledger: u32) -> Result<Value> {
  Ok(match value {
    Value::String(text) if is_address(text) => placeholder(id_of(ids, text.as_str(), ledger)?),
    Value::Array(items) => items
      .iter()
      .map(|item| pack(item, ids, ledger))
      .collect::<Result<_>>()?,
    Value::Object(fields) => Value::Object(
      fields
        .iter()
        .map(|(key, field)| Ok((key.clone(), pack(field, ids, ledger)?)))
        .collect::<Result<_>>()?,
    ),
    Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => value.clone(),
  })
}

fn placeholder(id: i32) -> Value {
  Value::Object(Map::from_iter([(PLACEHOLDER.to_owned(), Value::from(id))]))
}

fn placeholder_number(value: &Value) -> Option<&serde_json::Number> {
  let fields = value.as_object()?;
  if fields.len() != 1 {
    return None;
  }
  match fields.get(PLACEHOLDER)? {
    Value::Number(number) => Some(number),
    Value::Null | Value::Bool(_) | Value::String(_) | Value::Array(_) | Value::Object(_) => None,
  }
}

fn placeholder_id(value: &Value) -> Option<i32> {
  placeholder_number(value)?
    .as_i64()
    .and_then(|id| i32::try_from(id).ok())
}

/// Puts the full addresses back into stored arguments.
pub async fn unpack(client: &impl GenericClient, values: &mut [Value]) -> Result<()> {
  let mut wanted = BTreeSet::new();
  for value in values.iter() {
    collect_ids(value, &mut wanted);
  }
  if wanted.is_empty() {
    return Ok(());
  }
  let wanted: Vec<i32> = wanted.into_iter().collect();
  let mut addresses = HashMap::with_capacity(wanted.len());
  let sql = "SELECT id, address FROM arg_addresses WHERE id = ANY($1::int[])";
  for row in client.query(sql, &[&wanted]).await? {
    addresses.insert(row.try_get(0)?, row.try_get(1)?);
  }
  for value in values {
    restore(value, &addresses);
  }
  Ok(())
}

fn collect_ids(value: &Value, out: &mut BTreeSet<i32>) {
  if let Some(id) = placeholder_id(value) {
    out.insert(id);
    return;
  }
  match value {
    Value::Array(items) => items.iter().for_each(|item| collect_ids(item, out)),
    Value::Object(fields) => fields.values().for_each(|field| collect_ids(field, out)),
    Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
  }
}

fn restore(value: &mut Value, addresses: &HashMap<i32, String>) {
  if let Some(address) = placeholder_id(value).and_then(|id| addresses.get(&id)) {
    *value = Value::String(address.clone());
    return;
  }
  match value {
    Value::Array(items) => items.iter_mut().for_each(|item| restore(item, addresses)),
    Value::Object(fields) => fields
      .values_mut()
      .for_each(|field| restore(field, addresses)),
    Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
  }
}

/// The stored rows of one ledger, ordered by transaction hash.
pub async fn stored_rows(
  client: &impl GenericClient,
  ledger: u32,
  closed_at: Timestamp,
) -> Result<Vec<Row>> {
  // the time bound keeps the query to one chunk
  let rows = client
    .query(
      "SELECT c.contract_id, t.tx_hash, t.ledger_closed_at, f.name, t.args::text, t.fee_charged
       FROM contract_transactions t
       JOIN contracts c ON c.id = t.contract_id
       JOIN functions f ON f.id = t.function
       WHERE t.ledger = $1::bigint
         AND t.ledger_closed_at BETWEEN $2::timestamptz - interval '5 minutes' AND $2::timestamptz + interval '5 minutes'
       ORDER BY t.tx_hash",
      &[&i64::from(ledger), &closed_at],
    )
    .await?;
  let mut out = Vec::with_capacity(rows.len());
  let mut args = Vec::with_capacity(rows.len());
  for row in rows {
    let text: Option<String> = row.try_get(4)?;
    args.push(text.map_or(Ok(Value::Null), |text| parse_json(&text))?);
    out.push(Row {
      contract: bytes32(row.try_get(0)?)?,
      tx_hash: bytes32(row.try_get(1)?)?,
      ledger,
      closed_at: row.try_get(2)?,
      function: row.try_get(3)?,
      args: Value::Null,
      fee_charged: row.try_get(5)?,
    });
  }
  unpack(client, &mut args).await?;
  for (row, args) in out.iter_mut().zip(args) {
    row.args = args;
  }
  Ok(out)
}

pub fn bytes32(raw: &[u8]) -> Result<[u8; 32]> {
  raw
    .try_into()
    .map_err(|_| Error::Usage("a stored hash has the wrong length".to_owned()))
}
