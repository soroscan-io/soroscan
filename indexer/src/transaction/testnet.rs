//! The test network starts over from time to time, and the public archive then
//! gets a new folder, named after the day. Nothing of it is kept here.

use std::sync::Arc;
use std::time::Duration;

use reqwest::{Client, StatusCode, Url};
use tokio::sync::Mutex;
use tokio::time::Instant;

use super::find::{Older, Transactions};
use crate::error::{Error, Result};
use crate::history::reader::{Lake, SingleLedgers};
use crate::network::Network;
use crate::remote::{Archive, Rpc, USER_AGENT, read_limited};

pub const BUCKET_URL: &str = "https://aws-public-blockchain.s3.amazonaws.com";
const FOLDERS: &str = "v1.1/stellar/ledgers/testnet/";

const LIST_PATIENCE: Duration = Duration::from_secs(5);
const LIST_AGAIN: Duration = Duration::from_secs(600);
const MAX_LIST_BYTES: usize = 4 << 20;

/// The transactions of the test network, whichever folder is the newest.
pub struct Testnet {
  client: Client,
  bucket: Url,
  servers: Vec<Rpc>,
  horizon: Url,
  open: Mutex<Option<Folder>>,
}

struct Folder {
  address: String,
  listed_at: Instant,
  transactions: Arc<Transactions>,
}

impl Testnet {
  pub fn new(bucket: Url, servers: Vec<Rpc>, horizon: Url) -> Result<Self> {
    let client = Client::builder()
      .user_agent(USER_AGENT)
      .timeout(LIST_PATIENCE)
      .build()?;
    Ok(Self {
      client,
      bucket,
      servers,
      horizon,
      open: Mutex::new(None),
    })
  }

  pub async fn transactions(&self) -> Result<Arc<Transactions>> {
    let mut open = self.open.lock().await;
    if let Some(folder) = open.as_ref()
      && folder.listed_at.elapsed() < LIST_AGAIN
    {
      return Ok(Arc::clone(&folder.transactions));
    }
    let address = self.newest().await?;
    let transactions = match open.take() {
      Some(folder) if folder.address == address => folder.transactions,
      Some(_) | None => Arc::new(Transactions::new(
        Network::Testnet,
        self.servers.clone(),
        Older::horizon(self.horizon.clone())?,
        SingleLedgers::new(Lake::Archive(Archive::new(&address)?))?,
      )?),
    };
    *open = Some(Folder {
      address,
      listed_at: Instant::now(),
      transactions: Arc::clone(&transactions),
    });
    Ok(transactions)
  }

  /// The address of the newest folder.
  async fn newest(&self) -> Result<String> {
    let failed = |reason: String| Error::Unexpected(format!("the archive of testnet {reason}"));
    let mut url = self.bucket.clone();
    url.query_pairs_mut().extend_pairs([
      ("list-type", "2"),
      ("prefix", FOLDERS),
      ("delimiter", "/"),
    ]);
    let response = self.client.get(url).send().await?;
    if response.status() != StatusCode::OK {
      return Err(failed(format!("answered {}", response.status())));
    }
    let list = read_limited(response, MAX_LIST_BYTES).await?;
    let list = list.ok_or_else(|| failed("sent a list that is too large".to_owned()))?;
    let list = String::from_utf8_lossy(&list);
    let newest = newest_of(&list).ok_or_else(|| failed("has no folder".to_owned()))?;
    Ok(format!("{}{FOLDERS}{newest}", self.bucket))
  }
}

fn newest_of(list: &str) -> Option<&str> {
  let prefixes = list.split("<Prefix>").skip(1);
  let days = prefixes.filter_map(|text| {
    let (prefix, _) = text.split_once("</Prefix>")?;
    let day = prefix.strip_prefix(FOLDERS)?.strip_suffix('/')?;
    day.parse::<jiff::civil::Date>().is_ok().then_some(day)
  });
  days.max()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_newest_folder_is_that_of_the_last_day() {
    let list = |folders: &[&str]| {
      let folders = folders
        .iter()
        .map(|name| format!("<CommonPrefixes><Prefix>{FOLDERS}{name}</Prefix></CommonPrefixes>"));
      let own = format!("<ListBucketResult><Prefix>{FOLDERS}</Prefix>");
      own + &folders.collect::<String>()
    };
    let days = ["2025-12-18/", "2025-06-18/", "2025-12-17/", "test/"];
    assert_eq!(newest_of(&list(&days)), Some("2025-12-18"));
    assert_eq!(newest_of(&list(&["test/"])), None);
    assert_eq!(newest_of(&list(&[])), None);
  }
}
