//! In which ledger a transaction is, and what that ledger says about it.
//!
//! Whoever names the ledger is not believed: the transaction has to be there,
//! and the ledger has to match its own header.

use std::sync::Arc;
use std::time::Duration;

use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use tokio::time::{Instant, sleep};

use super::answer::Answer;
use super::contracts::Contracts;
use super::failure::Sentences;
use super::reading::Reading;
use crate::args::hex;
use crate::error::{Error, Result};
use crate::history::current::Current;
use crate::history::index::Index;
use crate::history::reader::SingleLedgers;
use crate::network::Network;
use crate::remote::{Rpc, USER_AGENT, read_limited};

// the archive has a ledger one to three seconds after the servers
const PATIENCE: Duration = Duration::from_secs(8);
const BETWEEN_TRIES: Duration = Duration::from_millis(500);

const HORIZON_PATIENCE: Duration = Duration::from_secs(8);
const MAX_BYTES: usize = 4 << 20;

/// Why there is no answer.
#[derive(Debug)]
pub enum NoAnswer {
  /// No transaction since this ledger has the hash.
  Nowhere { first_ledger: u32 },
  /// It closed so recently that the archive does not have it.
  TooNew,
  /// Nobody can say at this moment.
  Failed(Error),
}

impl From<Error> for NoAnswer {
  fn from(error: Error) -> Self {
    Self::Failed(error)
  }
}

/// Knows ledgers that the RPC servers no longer have.
pub enum Older {
  History(Arc<Current>),
  Horizon { client: Client, url: Url },
}

impl Older {
  pub fn horizon(url: Url) -> Result<Self> {
    let client = Client::builder()
      .user_agent(USER_AGENT)
      .timeout(HORIZON_PATIENCE)
      .build()?;
    Ok(Self::Horizon { client, url })
  }
}

pub struct Transactions {
  network: Network,
  servers: Vec<Rpc>,
  older: Older,
  ledgers: SingleLedgers,
  contracts: Contracts,
  sentences: Sentences,
  pub(super) patience: Duration,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seen {
  status: String,
  ledger: Option<u32>,
  oldest_ledger: u32,
}

#[derive(Deserialize)]
struct Recorded {
  ledger: u32,
}

#[derive(Deserialize)]
struct Root {
  history_elder_ledger: u32,
}

/// Ledgers in which it can be, and the ones that were searched.
struct Search {
  ledgers: Vec<u32>,
  first: u32,
  last: u32,
}

impl Transactions {
  pub fn new(
    network: Network,
    servers: Vec<Rpc>,
    older: Older,
    ledgers: SingleLedgers,
  ) -> Result<Self> {
    Ok(Self {
      network,
      contracts: Contracts::new(servers.clone()),
      servers,
      older,
      ledgers,
      sentences: Sentences::load()?,
      patience: PATIENCE,
    })
  }

  pub async fn answer(&self, hash: [u8; 32]) -> std::result::Result<Answer, NoAnswer> {
    let reading = self.find(hash).await?;
    let (contracts, codes) = reading.asks();
    let known = self.contracts.know(&contracts, &codes).await;
    Ok(Answer::new(&reading, &known, &self.sentences)?)
  }

  async fn find(&self, hash: [u8; 32]) -> std::result::Result<Reading, NoAnswer> {
    let recent = self.recent(hash).await;
    if let Ok(Search { ledgers, .. }) = &recent {
      for ledger in ledgers {
        if let Some(reading) = self.wait_for(*ledger, hash).await? {
          return Ok(reading);
        }
        eprintln!("api: transaction: not in ledger {ledger}, as a server said");
      }
    }
    match &self.older {
      Older::History(current) => {
        let search = in_history(current, hash).await?;
        for ledger in search.ledgers {
          if let Some(reading) = self.read(ledger, hash).await? {
            return Ok(reading);
          }
        }
        // the index is a day behind, and the servers have to know the rest
        let recent = recent?;
        let is_false = !recent.ledgers.is_empty();
        if is_false || recent.first > search.last.saturating_add(1) {
          let reason = format!("no one knows the ledgers after {}", search.last);
          return Err(Error::Unexpected(reason).into());
        }
        Err(NoAnswer::Nowhere {
          first_ledger: search.first,
        })
      }
      Older::Horizon { client, url } => {
        let path = format!("transactions/{}", hex(&hash));
        if let Some(Recorded { ledger }) = horizon(client, url, &path).await? {
          let reading = self.wait_for(ledger, hash).await?;
          return reading.ok_or_else(|| {
            let reason = format!("not in ledger {ledger}, as horizon said");
            Error::Unexpected(reason).into()
          });
        }
        let root = horizon::<Root>(client, url, "").await?;
        let root = root.ok_or_else(|| Error::Unexpected("horizon has no root".to_owned()))?;
        Err(NoAnswer::Nowhere {
          first_ledger: root.history_elder_ledger,
        })
      }
    }
  }

  async fn recent(&self, hash: [u8; 32]) -> Result<Search> {
    let mut failure = Error::Unexpected("no server is named".to_owned());
    for server in &self.servers {
      let question = json!({"hash": hex(&hash)});
      match server.ask::<Seen>("getTransaction", question).await {
        Ok(seen) => {
          return Ok(Search {
            ledgers: match seen.status.as_str() {
              "NOT_FOUND" => Vec::new(),
              _ => seen.ledger.into_iter().collect(),
            },
            first: seen.oldest_ledger,
            last: u32::MAX,
          });
        }
        Err(error) => failure = error,
      }
    }
    eprintln!("api: transaction: {failure}");
    Err(failure)
  }

  /// None when the ledger does not have it.
  async fn read(&self, ledger: u32, hash: [u8; 32]) -> Result<Option<Reading>> {
    let network = self.network;
    let read = move |meta: &_| Reading::find(network, ledger, meta, hash);
    self.ledgers.with(ledger, read).await
  }

  async fn wait_for(
    &self,
    ledger: u32,
    hash: [u8; 32],
  ) -> std::result::Result<Option<Reading>, NoAnswer> {
    let start = Instant::now();
    loop {
      match self.read(ledger, hash).await {
        Err(Error::NotAvailable(_)) if start.elapsed() < self.patience => {
          sleep(BETWEEN_TRIES).await
        }
        Err(Error::NotAvailable(_)) => return Err(NoAnswer::TooNew),
        outcome => return Ok(outcome?),
      }
    }
  }
}

async fn in_history(current: &Current, hash: [u8; 32]) -> Result<Search> {
  let failed = |reason: String| Error::Unexpected(format!("history: {reason}"));
  let index = current
    .index()
    .map_err(|reason| failed(reason.to_string()))?;
  let search = move |index: &Index| {
    Ok(Search {
      ledgers: index.ledgers(&hash)?,
      first: index.first_ledger(),
      last: index.last_ledger(),
    })
  };
  let search = current.read(&index, search).await;
  search.map_err(|reason| failed(reason.to_string()))
}

// None for what it does not know
async fn horizon<T: DeserializeOwned>(client: &Client, url: &Url, path: &str) -> Result<Option<T>> {
  let failed = |reason: String| Error::Unexpected(format!("horizon: {reason}"));
  let url = url.join(path).map_err(|error| failed(error.to_string()))?;
  let response = client.get(url).send().await?;
  match response.status() {
    StatusCode::NOT_FOUND => return Ok(None),
    StatusCode::OK => {}
    status => return Err(failed(format!("server answered {status}"))),
  }
  let body = read_limited(response, MAX_BYTES).await?;
  let body = body.ok_or_else(|| failed("response is too large".to_owned()))?;
  Ok(Some(serde_json::from_slice(&body)?))
}
