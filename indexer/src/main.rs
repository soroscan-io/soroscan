use std::process::ExitCode;

use soroscan_indexer::error::{Error, Result};
use soroscan_indexer::icons::Icons;
use soroscan_indexer::lake::STACK_BYTES;
use soroscan_indexer::remote::{ARCHIVE_URL, Archive};
use soroscan_indexer::run::FIRST_CONTRACT_LEDGER;
use soroscan_indexer::server::{self, Limits};
use soroscan_indexer::source::Source;
use soroscan_indexer::store::{Range, Store, connect};
use soroscan_indexer::{api, run, watch};
use tokio::signal::unix::{SignalKind, signal};

const USAGE: &str = "usage:
  indexer follow [--start N]
  indexer backfill --start N --end N [--concurrency N]
  indexer check [--start N] [--sample N] [--seed N]
  indexer api
  indexer watch
DATABASE_URL names the database; watch also needs ALERT_URL";

const DEFAULT_CONCURRENCY: u32 = 32;
const MAX_CONCURRENCY: u32 = 64;

fn main() -> ExitCode {
  let args: Vec<String> = std::env::args().skip(1).collect();
  let args: Vec<&str> = args.iter().map(String::as_str).collect();
  let outcome = match args.as_slice() {
    [command, flags @ ..] => serve(command, flags),
    [] => Err(Error::Usage(USAGE.to_owned())),
  };
  match outcome {
    Ok(()) => ExitCode::SUCCESS,
    Err(error) => {
      eprintln!("indexer: {error}");
      ExitCode::FAILURE
    }
  }
}

fn serve(command: &str, flags: &[&str]) -> Result<()> {
  let runtime = tokio::runtime::Builder::new_multi_thread()
    .enable_all()
    .thread_stack_size(STACK_BYTES)
    .build()
    .map_err(|error| Error::Usage(format!("start: {error}")))?;
  runtime.block_on(async {
    let mut terminate = signal(SignalKind::terminate())
      .map_err(|error| Error::Usage(format!("listen for signals: {error}")))?;
    // dropping the work rolls back an open transaction, so stopping at any
    // point leaves whole ledgers only
    tokio::select! {
      outcome = work(command, flags) => outcome,
      _ = terminate.recv() => Ok(()),
      _ = tokio::signal::ctrl_c() => Ok(()),
    }
  })
}

async fn work(command: &str, flags: &[&str]) -> Result<()> {
  match command {
    "follow" => {
      let [start] = numbers(flags, ["start"])?;
      let store = open().await?;
      let mut source = Source::pubnet(Archive::new(ARCHIVE_URL)?)?;
      run::follow(&store, &mut source, start.filter(|start| *start > 0)).await
    }
    "backfill" => {
      let [start, end, concurrency] = numbers(flags, ["start", "end", "concurrency"])?;
      let (Some(start), Some(end)) = (start, end) else {
        return Err(Error::Usage("backfill needs --start and --end".to_owned()));
      };
      if start == 0 || start > end {
        return Err(Error::Usage("backfill needs 0 < start <= end".to_owned()));
      }
      let concurrency = concurrency.unwrap_or(DEFAULT_CONCURRENCY);
      if !(1..=MAX_CONCURRENCY).contains(&concurrency) {
        return Err(Error::Usage(format!(
          "concurrency must be between 1 and {MAX_CONCURRENCY}"
        )));
      }
      let concurrency = usize::try_from(concurrency).unwrap_or(1);
      let archive = Archive::new(ARCHIVE_URL)?;
      run::backfill(&open().await?, &archive, Range { start, end }, concurrency).await
    }
    "check" => {
      let [start, sample, seed] = numbers(flags, ["start", "sample", "seed"])?;
      let store = Store::new(connect(&variable("DATABASE_URL")?)?);
      let archive = Archive::new(ARCHIVE_URL)?;
      run::check(
        &store,
        &archive,
        start.unwrap_or(FIRST_CONTRACT_LEDGER),
        sample.unwrap_or(2000),
        seed.unwrap_or(1).into(),
      )
      .await
    }
    "api" if flags.is_empty() => {
      let pool = connect(&variable("DATABASE_URL")?)?;
      let horizon = setting("HORIZON_URL");
      let icons = Icons::new(horizon.as_deref().unwrap_or("https://horizon.stellar.org"))?;
      let address = listen_address(setting("LISTEN_ADDR"));
      let listener = tokio::net::TcpListener::bind(&address)
        .await
        .map_err(|error| Error::Usage(format!("listen on {address}: {error}")))?;
      eprintln!("api: listening on {address}");
      server::serve(listener, api::routes(pool, icons), Limits::default()).await;
      Ok(())
    }
    "watch" if flags.is_empty() => {
      let pool = connect(&variable("DATABASE_URL")?)?;
      watch::watch(&pool, &variable("ALERT_URL")?).await
    }
    _ => Err(Error::Usage(USAGE.to_owned())),
  }
}

async fn open() -> Result<Store> {
  let store = Store::new(connect(&variable("DATABASE_URL")?)?);
  store.migrate().await?;
  Ok(store)
}

// an env file often lists a name without a value, which means "not set"
fn setting(name: &str) -> Option<String> {
  std::env::var(name).ok().filter(|value| !value.is_empty())
}

fn variable(name: &str) -> Result<String> {
  setting(name).ok_or_else(|| Error::Usage(format!("{name} must be set")))
}

// ":8082" is short for that port on every interface
fn listen_address(given: Option<String>) -> String {
  match given {
    None => "127.0.0.1:8082".to_owned(),
    Some(address) if address.starts_with(':') => format!("[::]{address}"),
    Some(address) => address,
  }
}

// accepts "--name value" and "--name=value"
fn numbers<const N: usize>(flags: &[&str], names: [&str; N]) -> Result<[Option<u32>; N]> {
  let mut words = flags.iter().flat_map(|flag| flag.splitn(2, '='));
  let mut out = [None; N];
  while let Some(flag) = words.next() {
    let name = flag.trim_start_matches('-');
    let slot = names
      .iter()
      .zip(out.iter_mut())
      .find(|(known, _)| **known == name)
      .map(|(_, slot)| slot)
      .ok_or_else(|| Error::Usage(format!("unknown option {flag}\n{USAGE}")))?;
    let value = words.next().and_then(|value| value.parse().ok());
    *slot = Some(value.ok_or_else(|| Error::Usage(format!("{flag} needs a number")))?);
  }
  Ok(out)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn understands_every_way_to_write_the_address() {
    for (given, wanted) in [
      (None, "127.0.0.1:8082"),
      (Some(":18082"), "[::]:18082"),
      (Some("127.0.0.1:9000"), "127.0.0.1:9000"),
    ] {
      assert_eq!(listen_address(given.map(str::to_owned)), wanted);
    }
  }
}
