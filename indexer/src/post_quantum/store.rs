use std::collections::{BTreeMap, BTreeSet};

use deadpool_postgres::{GenericClient, Pool, Transaction};
use jiff::Timestamp;

use super::find::{Found, Given};
use crate::error::{Error, Result};
use crate::store::bytes32;
use crate::transaction::code::Check;
use crate::transaction::signatures::Kind;

/// The checkpoint that says up to which ledger all of this is complete.
pub const CHECKPOINT: &str = "post-quantum";

/// The last ledger that is stored.
pub async fn last_ledger(client: &impl GenericClient) -> Result<Option<u32>> {
  let sql = "SELECT last_ledger FROM checkpoints WHERE name = $1";
  let row = client.query_opt(sql, &[&CHECKPOINT]).await?;
  row.map(|row| whole(row.try_get(0)?)).transpose()
}

fn whole(ledger: i64) -> Result<u32> {
  u32::try_from(ledger).map_err(|_| Error::Unexpected(format!("a checkpoint holds {ledger}")))
}

/// Stores ledgers that follow the last one without a gap, all or none of them.
/// Returns the signatures of which nobody can say what kind they are.
pub async fn save(pool: &Pool, first: u32, ledgers: &[Found]) -> Result<Vec<Given>> {
  let (Some(start), Some(end)) = (ledgers.first(), ledgers.last()) else {
    return Ok(Vec::new());
  };
  let mut client = pool.get().await?;
  let transaction = client.transaction().await?;
  move_on(&transaction, first, start.sequence, end).await?;
  let mut open = Vec::new();
  store_codes(&transaction, ledgers).await?;
  store_contracts(&transaction, ledgers).await?;
  let checks = known_checks(&transaction, ledgers).await?;
  for ledger in ledgers {
    for given in &ledger.given {
      match given.kind(&checks) {
        Some(Kind::Of(kind)) if kind.is_post_quantum() => {
          store_signature(&transaction, ledger, given, kind).await?;
        }
        Some(Kind::Unknown) => open.push(given.clone()),
        Some(Kind::Of(_) | Kind::HashX) | None => {}
      }
    }
  }
  transaction.commit().await?;
  Ok(open)
}

// a second program that writes the same would leave a gap or store things twice
async fn move_on(transaction: &Transaction<'_>, first: u32, start: u32, end: &Found) -> Result<()> {
  let sql = "INSERT INTO checkpoints (name, last_ledger) VALUES ($1, $2) ON CONFLICT DO NOTHING";
  let before = i64::from(first).saturating_sub(1);
  transaction.execute(sql, &[&CHECKPOINT, &before]).await?;
  let sql = "UPDATE checkpoints SET last_ledger = $2, updated_at = now()
    WHERE name = $1 AND last_ledger = $3";
  let before = i64::from(start).saturating_sub(1);
  let moved = transaction
    .execute(sql, &[&CHECKPOINT, &i64::from(end.sequence), &before])
    .await?;
  if moved == 0 {
    let reason = format!("ledger {start} does not follow the last one stored");
    return Err(Error::Unexpected(reason));
  }
  Ok(())
}

async fn store_codes(transaction: &Transaction<'_>, ledgers: &[Found]) -> Result<()> {
  let sql = "INSERT INTO post_quantum_codes (hash, kinds) VALUES ($1, $2) ON CONFLICT DO NOTHING";
  for (hash, checks) in ledgers.iter().flat_map(|ledger| &ledger.codes) {
    let kinds: Vec<&str> = checks.iter().map(|check| check.name()).collect();
    transaction
      .execute(sql, &[&hash.as_slice(), &kinds])
      .await?;
  }
  Ok(())
}

// only the last code of each contract counts, and one that keeps its code
// keeps its time
async fn store_contracts(transaction: &Transaction<'_>, ledgers: &[Found]) -> Result<()> {
  let mut runs = BTreeMap::new();
  for ledger in ledgers {
    for (contract, code) in &ledger.runs {
      let run = runs.entry(contract).or_insert((code, ledger.closed_at));
      if run.0 != code {
        *run = (code, ledger.closed_at);
      }
    }
  }
  let contracts: Vec<&[u8]> = runs.keys().map(|contract| contract.as_slice()).collect();
  let codes = runs
    .values()
    .map(|(code, _)| code.as_ref().map(<[u8; 32]>::as_slice));
  let codes: Vec<Option<&[u8]>> = codes.collect();
  let times: Vec<Timestamp> = runs.values().map(|(_, time)| *time).collect();
  let sql = "DELETE FROM post_quantum_contracts AS old
    USING unnest($1::bytea[], $2::bytea[]) AS new(contract, code)
    WHERE old.contract = new.contract AND old.code IS DISTINCT FROM new.code";
  transaction.execute(sql, &[&contracts, &codes]).await?;
  let sql = "INSERT INTO post_quantum_contracts (contract, code, since)
    SELECT new.contract, new.code, new.since
    FROM unnest($1::bytea[], $2::bytea[], $3::timestamptz[]) AS new(contract, code, since)
    JOIN post_quantum_codes ON hash = new.code
    ON CONFLICT DO NOTHING";
  transaction
    .execute(sql, &[&contracts, &codes, &times])
    .await?;
  Ok(())
}

async fn known_checks(
  transaction: &Transaction<'_>,
  ledgers: &[Found],
) -> Result<BTreeMap<[u8; 32], Vec<Check>>> {
  let given = ledgers.iter().flat_map(|ledger| &ledger.given);
  let wanted: BTreeSet<&[u8]> = given.flat_map(Given::codes).collect();
  let mut known = BTreeMap::new();
  if wanted.is_empty() {
    return Ok(known);
  }
  let wanted: Vec<&[u8]> = wanted.into_iter().collect();
  let sql = "SELECT hash, kinds FROM post_quantum_codes WHERE hash = ANY($1)";
  for row in transaction.query(sql, &[&wanted]).await? {
    let kinds: Vec<&str> = row.try_get(1)?;
    let checks = kinds.into_iter().map(|name| {
      Check::named(name).ok_or_else(|| Error::Unexpected(format!("no signature is named {name}")))
    });
    known.insert(bytes32(row.try_get(0)?)?, checks.collect::<Result<_>>()?);
  }
  Ok(known)
}

async fn store_signature(
  transaction: &Transaction<'_>,
  ledger: &Found,
  given: &Given,
  kind: Check,
) -> Result<()> {
  let sequence = i32::try_from(ledger.sequence)
    .map_err(|_| Error::Unexpected("a ledger is too large to store".to_owned()))?;
  let contract = given
    .called
    .as_ref()
    .map(|(contract, _)| contract.as_slice());
  let function = given.called.as_ref().map(|(_, function)| function.as_str());
  let sql = "INSERT INTO post_quantum_signatures
    (tx_hash, place, ledger, closed_at, account, contract, function, kind)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)";
  transaction
    .execute(
      sql,
      &[
        &given.tx_hash.as_slice(),
        &given.place,
        &sequence,
        &ledger.closed_at,
        &given.account.as_slice(),
        &contract,
        &function,
        &kind.name(),
      ],
    )
    .await?;
  Ok(())
}
