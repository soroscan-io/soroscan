use deadpool_postgres::{Pool, Transaction};
use jiff::Timestamp;
use serde::Serialize;
use stellar_strkey::Contract;
use tokio_postgres::IsolationLevel;

use super::store::last_ledger;
use crate::args::hex;
use crate::error::Result;
use crate::store::{Lease, bytes32};

/// The lists hold no more than this. The totals count everything.
const LONGEST_LIST: i64 = 1000;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Report {
  /// Up to here everything is known.
  pub last_ledger: u32,
  pub totals: Totals,
  /// The one that signed last comes first.
  pub accounts: Vec<Account>,
  /// The newest comes first.
  pub signatures: Vec<Signature>,
  /// The one that took up its code last comes first.
  pub contracts: Vec<Checker>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Totals {
  pub accounts: i64,
  pub signatures: i64,
  pub contracts: i64,
  pub programs: i64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Account {
  pub account: String,
  pub types: Vec<String>,
  pub signatures: i64,
  pub last_signed_at: Timestamp,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Signature {
  pub transaction_hash: String,
  pub closed_at: Timestamp,
  pub account: String,
  /// What the transaction called; None when it made a new contract.
  pub contract: Option<String>,
  pub function: Option<String>,
  #[serde(rename = "type")]
  pub kind: String,
}

/// A contract whose code can check post-quantum signatures.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Checker {
  pub contract: String,
  pub program: String,
  pub types: Vec<String>,
  pub since: Timestamp,
}

/// None before the first ledger is stored.
pub async fn report(pool: &Pool) -> Result<Option<Report>> {
  let mut lease = Lease::new(pool).await?;
  // all parts have to tell about the same ledger
  let snapshot = lease
    .client()?
    .build_transaction()
    .isolation_level(IsolationLevel::RepeatableRead)
    .read_only(true)
    .start()
    .await?;
  let Some(last_ledger) = last_ledger(&snapshot).await? else {
    return Ok(None);
  };
  let report = Report {
    last_ledger,
    totals: totals(&snapshot).await?,
    accounts: accounts(&snapshot).await?,
    signatures: signatures(&snapshot).await?,
    contracts: contracts(&snapshot).await?,
  };
  snapshot.commit().await?;
  lease.release();
  Ok(Some(report))
}

async fn totals(snapshot: &Transaction<'_>) -> Result<Totals> {
  let sql = "SELECT
      (SELECT count(DISTINCT account) FROM post_quantum_signatures),
      (SELECT count(*) FROM post_quantum_signatures),
      count(*), count(DISTINCT code)
    FROM post_quantum_contracts";
  let row = snapshot.query_one(sql, &[]).await?;
  Ok(Totals {
    accounts: row.try_get(0)?,
    signatures: row.try_get(1)?,
    contracts: row.try_get(2)?,
    programs: row.try_get(3)?,
  })
}

async fn accounts(snapshot: &Transaction<'_>) -> Result<Vec<Account>> {
  let sql = "SELECT account, array_agg(DISTINCT kind ORDER BY kind), count(*), max(closed_at)
    FROM post_quantum_signatures GROUP BY account ORDER BY 4 DESC, account LIMIT $1";
  let rows = snapshot.query(sql, &[&LONGEST_LIST]).await?;
  let account = |row: &tokio_postgres::Row| {
    Ok(Account {
      account: address(row.try_get(0)?)?,
      types: row.try_get(1)?,
      signatures: row.try_get(2)?,
      last_signed_at: row.try_get(3)?,
    })
  };
  rows.iter().map(account).collect()
}

async fn signatures(snapshot: &Transaction<'_>) -> Result<Vec<Signature>> {
  let sql = "SELECT tx_hash, closed_at, account, contract, function, kind
    FROM post_quantum_signatures ORDER BY closed_at DESC, tx_hash, place LIMIT $1";
  let rows = snapshot.query(sql, &[&LONGEST_LIST]).await?;
  let signature = |row: &tokio_postgres::Row| {
    let contract: Option<&[u8]> = row.try_get(3)?;
    Ok(Signature {
      transaction_hash: hex(row.try_get(0)?),
      closed_at: row.try_get(1)?,
      account: address(row.try_get(2)?)?,
      contract: contract.map(address).transpose()?,
      function: row.try_get(4)?,
      kind: row.try_get(5)?,
    })
  };
  rows.iter().map(signature).collect()
}

async fn contracts(snapshot: &Transaction<'_>) -> Result<Vec<Checker>> {
  let sql = "SELECT contract, code, kinds, since
    FROM post_quantum_contracts JOIN post_quantum_codes ON hash = code
    ORDER BY since DESC, contract LIMIT $1";
  let rows = snapshot.query(sql, &[&LONGEST_LIST]).await?;
  let contract = |row: &tokio_postgres::Row| {
    Ok(Checker {
      contract: address(row.try_get(0)?)?,
      program: hex(row.try_get(1)?),
      types: row.try_get(2)?,
      since: row.try_get(3)?,
    })
  };
  rows.iter().map(contract).collect()
}

fn address(id: &[u8]) -> Result<String> {
  Ok(format!("{}", Contract(bytes32(id)?)))
}
