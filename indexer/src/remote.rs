use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use reqwest::{Client, Response, StatusCode};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use stellar_xdr::LedgerCloseMeta;

use crate::error::{Error, Result, ledger_error};
use crate::extract::{LedgerCalls, extract, omits_diagnostics};
use crate::lake::{decode, decode_meta, object_key};
use crate::verify::{previous_hash, verify};

pub const ARCHIVE_URL: &str =
  "https://aws-public-blockchain.s3.amazonaws.com/v1.1/stellar/ledgers/pubnet";

// keeps a broken server from filling memory; real replies are a few megabytes
const MAX_RESPONSE_BYTES: usize = 256 << 20;

// a hundred programs at their largest
const MAX_RESULT_BYTES: usize = 32 << 20;

/// Some hosts refuse requests that do not name their client.
pub const USER_AGENT: &str = "stellar-indexer";

// servers share one code for every bad request, so only the text tells a
// ledger outside their range apart
const OUT_OF_RANGE_TEXT: &str = "latest ledger";

/// A ledger that passed every check against its own header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedLedger {
  pub sequence: u32,
  pub hash: [u8; 32],
  pub previous_hash: [u8; 32],
  pub omits_diagnostics: bool,
  pub found: LedgerCalls,
}

impl CheckedLedger {
  pub fn new(sequence: u32, meta: &LedgerCloseMeta) -> Result<Self> {
    Ok(Self {
      sequence,
      hash: verify(sequence, meta, None)?,
      previous_hash: previous_hash(meta),
      omits_diagnostics: omits_diagnostics(meta),
      found: extract(meta)?,
    })
  }

  /// Fails unless this ledger is the direct successor of the one with `hash`.
  pub fn follows(&self, hash: Option<[u8; 32]>) -> Result<()> {
    if hash.is_some_and(|hash| hash != self.previous_hash) {
      return Err(ledger_error(
        self.sequence,
        "does not follow the ledger before it",
      ));
    }
    Ok(())
  }
}

pub trait Fetch {
  fn fetch(&self, sequence: u32) -> impl Future<Output = Result<CheckedLedger>> + Send;
}

/// The public ledger archive over HTTP.
#[derive(Clone)]
pub struct Archive {
  client: Client,
  base_url: String,
}

impl Archive {
  pub fn new(base_url: &str) -> Result<Self> {
    Ok(Self {
      client: client(Duration::from_secs(60))?,
      base_url: base_url.trim_end_matches('/').to_owned(),
    })
  }

  /// The object of a ledger as the archive stores it, compressed.
  pub async fn download(&self, sequence: u32) -> Result<Vec<u8>> {
    let url = format!("{}/{}", self.base_url, object_key(sequence));
    let response = self.client.get(url).send().await?;
    if response.status() == StatusCode::NOT_FOUND {
      return Err(Error::NotAvailable(sequence));
    }
    body_of(sequence, response).await
  }
}

impl Fetch for Archive {
  async fn fetch(&self, sequence: u32) -> Result<CheckedLedger> {
    let compressed = self.download(sequence).await?;
    let task = move || CheckedLedger::new(sequence, &decode(sequence, &compressed)?);
    tokio::task::spawn_blocking(task).await?
  }
}

/// A Stellar RPC server, which keeps about the last seven days.
#[derive(Clone)]
pub struct Rpc {
  client: Client,
  url: String,
}

impl Rpc {
  pub fn new(url: &str) -> Result<Self> {
    Ok(Self {
      client: client(Duration::from_secs(30))?,
      url: url.to_owned(),
    })
  }

  /// The result of any other request.
  pub async fn ask<T: DeserializeOwned>(&self, method: &str, params: Value) -> Result<T> {
    let request = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    let response = self.client.post(&self.url).json(&request).send().await?;
    let failed = |reason: String| Error::Unexpected(format!("rpc, {method}: {reason}"));
    if response.status() != StatusCode::OK {
      return Err(failed(format!("server answered {}", response.status())));
    }
    let body = read_limited(response, MAX_RESULT_BYTES).await?;
    let body = body.ok_or_else(|| failed("response is too large".to_owned()))?;
    let answer: RpcAnswer<T> = serde_json::from_slice(&body)?;
    if let Some(error) = answer.error {
      return Err(failed(error.message));
    }
    answer.result.ok_or_else(|| failed("no result".to_owned()))
  }
}

#[derive(Deserialize)]
#[serde(bound = "T: Deserialize<'de>")]
struct RpcAnswer<T> {
  result: Option<T>,
  error: Option<RpcError>,
}

#[derive(Deserialize)]
struct RpcReply {
  #[serde(default)]
  result: Option<RpcResult>,
  #[serde(default)]
  error: Option<RpcError>,
}

#[derive(Deserialize)]
struct RpcResult {
  #[serde(default)]
  ledgers: Vec<RpcLedger>,
}

#[derive(Deserialize)]
struct RpcLedger {
  #[serde(rename = "metadataXdr")]
  metadata_xdr: String,
}

#[derive(Deserialize)]
struct RpcError {
  message: String,
}

impl Fetch for Rpc {
  async fn fetch(&self, sequence: u32) -> Result<CheckedLedger> {
    let request = json!({
      "jsonrpc": "2.0",
      "id": 1,
      "method": "getLedgers",
      "params": {"startLedger": sequence, "pagination": {"limit": 1}},
    });
    let response = self.client.post(&self.url).json(&request).send().await?;
    let body = body_of(sequence, response).await?;
    let task = move || CheckedLedger::new(sequence, &meta_of(sequence, &body)?);
    tokio::task::spawn_blocking(task).await?
  }
}

fn meta_of(sequence: u32, body: &[u8]) -> Result<LedgerCloseMeta> {
  let reply: RpcReply = serde_json::from_slice(body)?;
  if let Some(error) = reply.error {
    if error.message.contains(OUT_OF_RANGE_TEXT) {
      return Err(Error::NotAvailable(sequence));
    }
    return Err(ledger_error(
      sequence,
      format!("rpc error: {}", error.message),
    ));
  }
  let ledger = reply
    .result
    .and_then(|result| result.ledgers.into_iter().next())
    .ok_or(Error::NotAvailable(sequence))?;
  let raw = STANDARD
    .decode(ledger.metadata_xdr)
    .map_err(|_| ledger_error(sequence, "rpc sent invalid base64"))?;
  decode_meta(&raw)
}

fn client(timeout: Duration) -> Result<Client> {
  Ok(
    Client::builder()
      .user_agent(USER_AGENT)
      .timeout(timeout)
      .connect_timeout(Duration::from_secs(10))
      .pool_max_idle_per_host(256)
      .build()?,
  )
}

async fn body_of(sequence: u32, response: Response) -> Result<Vec<u8>> {
  if response.status() != StatusCode::OK {
    return Err(ledger_error(
      sequence,
      format!("server answered {}", response.status()),
    ));
  }
  read_limited(response, MAX_RESPONSE_BYTES)
    .await?
    .ok_or_else(|| ledger_error(sequence, "response is too large"))
}

/// Reads a body, or gives None once it grows past `limit` bytes.
pub async fn read_limited(mut response: Response, limit: usize) -> Result<Option<Vec<u8>>> {
  let mut body = Vec::new();
  while let Some(chunk) = response.chunk().await? {
    if body.len().saturating_add(chunk.len()) > limit {
      return Ok(None);
    }
    body.extend_from_slice(&chunk);
  }
  Ok(Some(body))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::lake::fixture;
  use stellar_xdr::{Limits, WriteXdr};

  const LEDGER: u32 = 65_633_433;

  fn reply(meta: &LedgerCloseMeta) -> Vec<u8> {
    let raw = STANDARD.encode(meta.to_xdr(Limits::none()).unwrap());
    json!({"result": {"ledgers": [{"metadataXdr": raw}]}})
      .to_string()
      .into_bytes()
  }

  #[test]
  fn accepts_a_real_ledger_and_rejects_another_one() {
    let meta = fixture(LEDGER);
    let body = reply(&meta);
    let ledger = CheckedLedger::new(LEDGER, &meta_of(LEDGER, &body).unwrap()).unwrap();
    assert!(!ledger.found.calls.is_empty());
    assert!(!ledger.omits_diagnostics);
    assert!(CheckedLedger::new(LEDGER + 1, &meta_of(LEDGER, &body).unwrap()).is_err());
  }

  #[test]
  fn tells_waiting_from_failure() {
    let out_of_range = r#"{"error":{"code":-32600,"message":"start ledger (9) must be between the oldest ledger: 1 and the latest ledger: 8 for this rpc instance"}}"#;
    for (body, waiting) in [
      (out_of_range, true),
      (r#"{"result":{"ledgers":[]}}"#, true),
      (
        r#"{"error":{"code":-32600,"message":"bad request"}}"#,
        false,
      ),
      (r#"{"result":{"ledgers":[{"metadataXdr":"AAAA"}]}}"#, false),
      ("<html>", false),
    ] {
      let error = meta_of(9, body.as_bytes()).unwrap_err();
      assert_eq!(
        matches!(error, Error::NotAvailable(9)),
        waiting,
        "{body}: {error}"
      );
    }
  }
}
