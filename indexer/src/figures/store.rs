use std::collections::BTreeSet;
use std::time::Instant;

use deadpool_postgres::{Object, Pool};
use jiff::{SignedDuration, Timestamp};
use tokio_postgres::Row;
use tokio_postgres::types::ToSql;

use super::model::Figures;
use crate::error::{Error, Result};
use crate::query::{REQUEST_LIMIT, deadline, limit_time};
use crate::store::{Lease, bytes32};

const HOUR: i64 = 3600;
const COLUMNS: &str = "contract, taken_at, ledger, from_ledger, is_proven, figures::text";

/// The answer to a question that may not take longer than any other request.
pub(super) async fn rows(
  pool: &Pool,
  sql: &str,
  parameters: &[&(dyn ToSql + Sync)],
) -> Result<Vec<Row>> {
  let mut lease = Lease::new(pool).await?;
  let outcome = rows_in_time(lease.client()?, sql, parameters).await;
  lease.release();
  outcome
}

async fn rows_in_time(
  client: &mut Object,
  sql: &str,
  parameters: &[&(dyn ToSql + Sync)],
) -> Result<Vec<Row>> {
  let transaction = client.transaction().await?;
  limit_time(&transaction, deadline(Instant::now(), REQUEST_LIMIT)).await?;
  let rows = transaction.query(sql, parameters).await?;
  transaction.commit().await?;
  Ok(rows)
}

/// The start of an hour.
pub fn hour_of(time: Timestamp) -> Timestamp {
  let second = time.as_second();
  let start = second.saturating_sub(second.rem_euclid(HOUR));
  Timestamp::from_second(start).unwrap_or(time)
}

/// Keeps the first figures of each hour that the contract told itself. They
/// take the place of what was read from a ledger, never the other way round.
pub async fn save(pool: &Pool, figures: &Figures) -> Result<()> {
  let ledger = i32::try_from(figures.ledger)
    .map_err(|_| Error::Unexpected("a ledger is too large to store".to_owned()))?;
  let sql = "INSERT INTO contract_figures AS old
      (contract, hour, taken_at, ledger, from_ledger, is_proven, figures)
    VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb)
    ON CONFLICT (contract, hour) DO UPDATE SET
      taken_at = EXCLUDED.taken_at, ledger = EXCLUDED.ledger,
      from_ledger = EXCLUDED.from_ledger,
      is_proven = EXCLUDED.is_proven, figures = EXCLUDED.figures
    WHERE old.from_ledger";
  let holdings = serde_json::to_string(&figures.holdings)?;
  let client = pool.get().await?;
  client
    .execute(
      sql,
      &[
        &figures.contract.as_slice(),
        &hour_of(figures.taken_at),
        &figures.taken_at,
        &ledger,
        &figures.from_ledger,
        &figures.is_proven,
        &holdings,
      ],
    )
    .await?;
  Ok(())
}

/// The contracts that told their figures in the hour that starts at `hour`.
pub async fn told_in(pool: &Pool, hour: Timestamp) -> Result<BTreeSet<[u8; 32]>> {
  let sql = "SELECT contract FROM contract_figures WHERE hour = $1 AND NOT from_ledger";
  let rows = pool.get().await?.query(sql, &[&hour]).await?;
  rows.iter().map(|row| bytes32(row.try_get(0)?)).collect()
}

/// The newest figures of each of these contracts that has any, in their order.
pub async fn newest(pool: &Pool, contracts: &[[u8; 32]]) -> Result<Vec<Figures>> {
  let contracts: Vec<&[u8]> = contracts.iter().map(<[u8; 32]>::as_slice).collect();
  let sql = format!(
    "SELECT newest.* FROM unnest($1::bytea[]) WITH ORDINALITY AS wanted(id, place)
     CROSS JOIN LATERAL (
       SELECT {COLUMNS} FROM contract_figures WHERE contract = wanted.id
       ORDER BY hour DESC LIMIT 1
     ) newest
     ORDER BY place"
  );
  let rows = rows(pool, &sql, &[&contracts]).await?;
  rows.iter().map(figures_of).collect()
}

/// The figures of the last `days` days, oldest first: of every hour, or the
/// last of every day.
pub async fn since(
  pool: &Pool,
  contract: [u8; 32],
  now: Timestamp,
  days: u16,
  hourly: bool,
) -> Result<Vec<Figures>> {
  let start = start_of(now, days);
  let sql = if hourly {
    format!(
      "SELECT {COLUMNS} FROM contract_figures WHERE contract = $1 AND hour > $2 AND hour <= $3 ORDER BY hour"
    )
  } else {
    // one look for each day, however many hours it has
    format!(
      "SELECT last.* FROM generate_series(date_bin('24 hours', $2, 'epoch'), $3, interval '24 hours') AS day
       CROSS JOIN LATERAL (
         SELECT {COLUMNS} FROM contract_figures
         WHERE contract = $1 AND hour > $2 AND hour >= day AND hour < day + interval '24 hours'
         ORDER BY hour DESC LIMIT 1
       ) last
       ORDER BY day"
    )
  };
  let rows = rows(pool, &sql, &[&contract.as_slice(), &start, &now]).await?;
  rows.iter().map(figures_of).collect()
}

/// Every contract that has figures, and the hour of the first ones.
pub async fn known(pool: &Pool) -> Result<Vec<([u8; 32], Timestamp)>> {
  // jumps from one contract to the next, past all its hours
  let sql = "WITH RECURSIVE known AS (
      (SELECT contract, hour FROM contract_figures ORDER BY contract, hour LIMIT 1)
      UNION ALL
      SELECT next.contract, next.hour FROM known CROSS JOIN LATERAL (
        SELECT contract, hour FROM contract_figures WHERE contract > known.contract
        ORDER BY contract, hour LIMIT 1
      ) next
    )
    SELECT contract, hour FROM known";
  let rows = rows(pool, sql, &[]).await?;
  let read = |row: &tokio_postgres::Row| Ok((bytes32(row.try_get(0)?)?, row.try_get(1)?));
  rows.iter().map(read).collect()
}

/// The last figures of every day for each of these contracts, oldest first.
pub async fn days(
  pool: &Pool,
  contracts: &[[u8; 32]],
  now: Timestamp,
  days: u16,
) -> Result<Vec<Figures>> {
  let contracts: Vec<&[u8]> = contracts.iter().map(<[u8; 32]>::as_slice).collect();
  let sql = format!(
    "SELECT last.* FROM unnest($1::bytea[]) WITH ORDINALITY AS wanted(id, place)
     CROSS JOIN generate_series(date_bin('24 hours', $2, 'epoch'), $3, interval '24 hours') AS day
     CROSS JOIN LATERAL (
       SELECT {COLUMNS} FROM contract_figures
       WHERE contract = wanted.id AND hour > $2 AND hour >= day AND hour < day + interval '24 hours'
       ORDER BY hour DESC LIMIT 1
     ) last
     ORDER BY day, place"
  );
  let rows = rows(pool, &sql, &[&contracts, &start_of(now, days), &now]).await?;
  rows.iter().map(figures_of).collect()
}

fn start_of(now: Timestamp, days: u16) -> Timestamp {
  let back = SignedDuration::from_hours(i64::from(days).saturating_mul(24));
  now.checked_sub(back).unwrap_or(Timestamp::UNIX_EPOCH)
}

fn figures_of(row: &Row) -> Result<Figures> {
  let ledger: i32 = row.try_get(2)?;
  Ok(Figures {
    contract: bytes32(row.try_get(0)?)?,
    taken_at: row.try_get(1)?,
    ledger: u32::try_from(ledger)
      .map_err(|_| Error::Unexpected(format!("figures of ledger {ledger}")))?,
    from_ledger: row.try_get(3)?,
    is_proven: row.try_get(4)?,
    holdings: serde_json::from_str(row.try_get(5)?)?,
  })
}
