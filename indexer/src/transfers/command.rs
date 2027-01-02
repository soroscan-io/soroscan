use std::io::Write;
use std::path::PathBuf;

use futures_util::StreamExt;
use stellar_xdr::{
  AccountId, AlphaNum4, AlphaNum12, Asset, AssetCode4, AssetCode12, ContractIdPreimage, PublicKey,
  Uint256,
};

use crate::args::hex;
use crate::error::{Error, Result};
use crate::history::build::LEDGERS_PER_CHUNK;
use crate::history::command::{Options, reader, room};
use crate::history::events::contract_of;
use crate::history::model::{Address, Token};
use crate::network::Network;
use crate::transfers::extract::LedgerTransfers;
use crate::transfers::store::{Index, Store};
use crate::transfers::transfer::Transfer;

pub const USAGE: &str = "  indexer transfers build --dir DIR --first N --last N [--requests N] [--threads N] [--keep-free GB] [--lake FOLDER]
  indexer transfers check --dir DIR
  indexer transfers dump --first N --last N [--requests N] [--threads N] [--lake FOLDER]";

/// Runs `indexer transfers`, with the words that follow it.
pub async fn run(words: &[&str]) -> Result<()> {
  let (command, options) = words.split_first().unwrap_or((&"", &[]));
  let mut options = Options::read(options)?;
  match *command {
    "build" => {
      let (first, last) = span(&mut options)?;
      let room = room(&mut options)?;
      let reader = reader(&mut options)?;
      options.finish()?;
      let mut store = Store::open(room)?;
      let mut start = first;
      while start <= last {
        // segments end where the folders of the archive do
        let end = start.saturating_sub(start % LEDGERS_PER_CHUNK);
        let end = end.saturating_add(LEDGERS_PER_CHUNK - 1).min(last);
        let ledgers = reader.each(start..=end, LedgerTransfers::read);
        store = store.build(ledgers, start, end).await?;
        start = end.saturating_add(1);
      }
      Ok(())
    }
    "check" => {
      let folder = options.path("dir");
      options.finish()?;
      let folder: PathBuf = folder.ok_or_else(|| Error::Usage("check needs --dir".to_owned()))?;
      let index = Index::open(&folder)?;
      index.check_files(&folder)?;
      for segment in &index.manifest().segments {
        let (first, last) = (segment.first_ledger, segment.last_ledger);
        println!("{first}-{last}: {} transfers", segment.transfers);
      }
      Ok(())
    }
    "dump" => {
      let (first, last) = span(&mut options)?;
      let reader = reader(&mut options)?;
      options.finish()?;
      let mut out = std::io::BufWriter::new(std::io::stdout().lock());
      let mut ledgers = std::pin::pin!(reader.each(first..=last, LedgerTransfers::read));
      while let Some(ledger) = ledgers.next().await {
        for transfer in ledger?.transfers {
          writeln!(out, "{}", line(&transfer)?).map_err(Error::Zstd)?;
        }
      }
      Ok(())
    }
    _ => Err(Error::Usage(format!("usage:\n{USAGE}"))),
  }
}

fn span(options: &mut Options<'_>) -> Result<(u32, u32)> {
  match (options.number("first")?, options.number("last")?) {
    (Some(first), Some(last)) if first <= last => Ok((first, last)),
    (_, _) => Err(Error::Usage(
      "--first and --last name the ledgers".to_owned(),
    )),
  }
}

/// A transfer as one line of text, with the contract of its token, which has one
/// name only.
pub fn line(transfer: &Transfer) -> Result<String> {
  let side = |address: Option<Address>| address.map_or("-".to_owned(), |it| it.to_string());
  Ok(format!(
    "{} {} {} {} {} {} {} {}",
    transfer.moment,
    transfer.way.name(),
    side(transfer.from),
    side(transfer.to),
    hex(&contract(&transfer.sent.token)?),
    transfer.sent.amount,
    hex(&contract(&transfer.received.token)?),
    transfer.received.amount
  ))
}

fn contract(token: &Token) -> Result<[u8; 32]> {
  let issuer = |id: [u8; 32]| AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(id)));
  let asset = match *token {
    Token::Contract(id) => return Ok(id),
    Token::Native => Asset::Native,
    Token::Credit4 { code, issuer: id } => Asset::CreditAlphanum4(AlphaNum4 {
      asset_code: AssetCode4(code),
      issuer: issuer(id),
    }),
    Token::Credit12 { code, issuer: id } => Asset::CreditAlphanum12(AlphaNum12 {
      asset_code: AssetCode12(code),
      issuer: issuer(id),
    }),
  };
  contract_of(Network::Mainnet, ContractIdPreimage::Asset(asset))
}
