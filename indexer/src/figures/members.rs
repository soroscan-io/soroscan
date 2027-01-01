//! The pools and vaults that contracts of the public list name as their own.

use std::collections::{BTreeMap, HashMap};

use deadpool_postgres::Pool;
use jiff::Timestamp;
use tokio_postgres::Row;

use super::named::Naming;
use super::store::rows;
use crate::error::Result;
use crate::store::bytes32;

/// Once named, a contract stays, because it was one of them in the past.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
  pub contract: [u8; 32],
  pub named_by: [u8; 32],
  /// In the words of the contract, which anybody can choose.
  pub name: Option<String>,
  /// Anybody can make one through the contract that names it.
  pub is_open: bool,
  /// It stands in the public list itself.
  pub is_listed: bool,
  /// The most that it held so far, in whole dollars.
  pub most: i64,
}

pub type Members = HashMap<[u8; 32], Member>;

const COLUMNS: &str = "contract, named_by, name, is_open, is_listed, most";

fn member(row: &Row) -> Result<Member> {
  Ok(Member {
    contract: bytes32(row.try_get(0)?)?,
    named_by: bytes32(row.try_get(1)?)?,
    name: row.try_get(2)?,
    is_open: row.try_get(3)?,
    is_listed: row.try_get(4)?,
    most: row.try_get(5)?,
  })
}

/// All of them, the largest first.
pub async fn all(pool: &Pool) -> Result<Vec<Member>> {
  let sql = format!("SELECT {COLUMNS} FROM named_contracts ORDER BY most DESC, contract");
  let rows = rows(pool, &sql, &[]).await?;
  rows.iter().map(member).collect()
}

/// Those among `asked`, and the `limit` largest that one of `asked` names.
pub async fn of(pool: &Pool, asked: &[[u8; 32]], limit: u16) -> Result<Members> {
  let asked: Vec<&[u8]> = asked.iter().map(<[u8; 32]>::as_slice).collect();
  let sql = format!(
    "SELECT {COLUMNS} FROM named_contracts WHERE contract = ANY($1)
     UNION
     (SELECT {COLUMNS} FROM named_contracts WHERE named_by = ANY($1)
      ORDER BY most DESC, contract LIMIT $2)"
  );
  let rows = rows(pool, &sql, &[&asked, &i64::from(limit)]).await?;
  let members = rows.iter().map(member);
  members
    .map(|member| member.map(|member| (member.contract, member)))
    .collect()
}

/// What those that one of `asked` names beyond the `limit` largest have held
/// at most, in whole dollars.
pub async fn beyond(pool: &Pool, asked: &[[u8; 32]], limit: u16) -> Result<Vec<i64>> {
  let asked: Vec<&[u8]> = asked.iter().map(<[u8; 32]>::as_slice).collect();
  let sql = "SELECT most FROM (
      SELECT contract, most FROM named_contracts WHERE named_by = ANY($1)
      ORDER BY most DESC, contract OFFSET $2
    ) AS rest WHERE NOT contract = ANY($1)";
  let rows = rows(pool, sql, &[&asked, &i64::from(limit)]).await?;
  rows.iter().map(|row| Ok(row.try_get(0)?)).collect()
}

/// When each of them was asked last, without those that never were.
pub(super) async fn asked(pool: &Pool) -> Result<BTreeMap<[u8; 32], Timestamp>> {
  let sql = "SELECT contract, asked_at FROM named_contracts WHERE asked_at IS NOT NULL";
  let rows = rows(pool, sql, &[]).await?;
  let read = |row: &Row| Ok((bytes32(row.try_get(0)?)?, row.try_get(1)?));
  rows.iter().map(read).collect()
}

/// Keeps that a contract was asked, which does nothing for one that nobody
/// names.
pub(super) async fn note_asked(pool: &Pool, contract: [u8; 32], at: Timestamp) -> Result<()> {
  let sql = "UPDATE named_contracts SET asked_at = $2 WHERE contract = $1";
  let client = pool.get().await?;
  client.execute(sql, &[&contract.as_slice(), &at]).await?;
  Ok(())
}

/// How many `by` has named so far.
pub(super) async fn count(pool: &Pool, by: [u8; 32]) -> Result<u32> {
  let sql = "SELECT count(*) FROM named_contracts WHERE named_by = $1";
  let row = pool.get().await?.query_one(sql, &[&by.as_slice()]).await?;
  let count: i64 = row.try_get(0)?;
  Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// Keeps what `by` names. Whoever named a contract first keeps it.
pub async fn keep(pool: &Pool, by: [u8; 32], naming: Naming, named: &[[u8; 32]]) -> Result<()> {
  let named: Vec<&[u8]> = named.iter().map(<[u8; 32]>::as_slice).collect();
  let sql = "INSERT INTO named_contracts (contract, named_by, is_open)
    SELECT DISTINCT contract, $2::bytea, $3::boolean FROM unnest($1::bytea[]) AS contract
    ON CONFLICT (contract) DO NOTHING";
  let client = pool.get().await?;
  client
    .execute(sql, &[&named, &by.as_slice(), &naming.is_open()])
    .await?;
  Ok(())
}

/// Keeps which of them stand in the public list now.
pub async fn mark(pool: &Pool, listed: &[[u8; 32]]) -> Result<()> {
  let listed: Vec<&[u8]> = listed.iter().map(<[u8; 32]>::as_slice).collect();
  let sql = "UPDATE named_contracts SET is_listed = NOT is_listed
    WHERE is_listed <> (contract = ANY($1))";
  let client = pool.get().await?;
  client.execute(sql, &[&listed]).await?;
  Ok(())
}

/// Keeps what contracts call themselves now.
pub(super) async fn rename(pool: &Pool, names: &[([u8; 32], Option<String>)]) -> Result<()> {
  let contracts: Vec<&[u8]> = names.iter().map(|(id, _)| id.as_slice()).collect();
  let names: Vec<Option<&str>> = names.iter().map(|(_, name)| name.as_deref()).collect();
  let sql = "UPDATE named_contracts AS old SET name = new.name
    FROM unnest($1::bytea[], $2::text[]) AS new (contract, name)
    WHERE old.contract = new.contract AND old.name IS DISTINCT FROM new.name";
  let client = pool.get().await?;
  client.execute(sql, &[&contracts, &names]).await?;
  Ok(())
}

/// Keeps what they hold now, in whole dollars, when it never was more. One with
/// None has no proof of anything and starts again from zero.
pub async fn rate(pool: &Pool, worth: &BTreeMap<[u8; 32], Option<i64>>) -> Result<()> {
  let contracts: Vec<&[u8]> = worth.keys().map(<[u8; 32]>::as_slice).collect();
  let dollars: Vec<Option<i64>> = worth.values().copied().collect();
  let sql = "UPDATE named_contracts AS old SET most = coalesce(new.most, 0)
    FROM unnest($1::bytea[], $2::bigint[]) AS new (contract, most)
    WHERE old.contract = new.contract
      AND (old.most < new.most OR new.most IS NULL AND old.most > 0)";
  let client = pool.get().await?;
  client.execute(sql, &[&contracts, &dollars]).await?;
  Ok(())
}
