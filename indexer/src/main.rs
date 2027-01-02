use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;

use mimalloc::MiMalloc;
use reqwest::Url;
use soroscan_indexer::api::history::History;
use soroscan_indexer::api::transfers::Transfers;
use soroscan_indexer::error::{Error, Result};
use soroscan_indexer::figures::chain::Servers;
use soroscan_indexer::figures::past::Past;
use soroscan_indexer::figures::prices::{Exchange, Keeper};
use soroscan_indexer::figures::record::Recorder;
use soroscan_indexer::history::reader::{Lake, SingleLedgers};
use soroscan_indexer::icons::Icons;
use soroscan_indexer::lake::STACK_BYTES;
use soroscan_indexer::network::Network;
use soroscan_indexer::pages::{self, Pages};
use soroscan_indexer::remote::{ARCHIVE_URL, Archive, Rpc};
use soroscan_indexer::run::FIRST_CONTRACT_LEDGER;
use soroscan_indexer::server::{self, Limits};
use soroscan_indexer::source::{FALLBACK_URLS, Source};
use soroscan_indexer::store::{Range, Store, connect};
use soroscan_indexer::transaction::find::{Older, Transactions};
use soroscan_indexer::transaction::testnet::{BUCKET_URL, Testnet};
use soroscan_indexer::{api, forget, history, post_quantum, run, transfers, watch};
use stellar_strkey::Contract;
use tokio::net::TcpListener;
use tokio::runtime::{Builder, Runtime};
use tokio::signal::unix::{SignalKind, signal};

const USAGE: &str = "usage:
  indexer follow [--start N]
  indexer backfill --start N --end N [--concurrency N]
  indexer check [--start N] [--sample N] [--seed N]
  indexer forget [--delete]
  indexer post-quantum [--start N] [--end N] [--concurrency N]
  indexer figures
  indexer past-figures [--days N] [CONTRACT...]
  indexer api
  indexer pages
  indexer watch
  indexer history build|merge|follow|dump|sizes|calls|lives|totals
  indexer transfers build|check|dump
DATABASE_URL names the database; watch also needs ALERT_URL, pages WEB_DIR,
forget HISTORY_DIR";

const DEFAULT_CONCURRENCY: u32 = 32;
const MAX_CONCURRENCY: u32 = 64;
const FEW_AT_ONCE: u32 = 4; // other programs need the processor too
const HORIZON_URL: &str = "https://horizon.stellar.org";
const TESTNET_RPC_URL: &str = "https://soroban-testnet.stellar.org";
const TESTNET_HORIZON_URL: &str = "https://horizon-testnet.stellar.org";
const API_URL: &str = "https://api.soroscan.io";
const DEFAULT_DAYS: u32 = 90;
const LABELS_URL: &str = "https://soroscan-io.github.io/directory";

// reading history makes billions of small pieces in one thread and drops them
// in another; the allocator of Linux is slow at that and holds on to more
// memory with every chunk
#[global_allocator]
static ALLOCATOR: MiMalloc = MiMalloc;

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

fn runtime(command: &str, flags: &[&str]) -> Result<Runtime> {
  let mut builder = Builder::new_multi_thread();
  if matches!(command, "history" | "transfers") {
    builder.max_blocking_threads(history::command::blocking_threads(flags));
  }
  let runtime = builder.enable_all().thread_stack_size(STACK_BYTES).build();
  runtime.map_err(|error| Error::Usage(format!("start: {error}")))
}

fn serve(command: &str, flags: &[&str]) -> Result<()> {
  runtime(command, flags)?.block_on(async {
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
    "post-quantum" => {
      let [start, end, concurrency] = numbers(flags, ["start", "end", "concurrency"])?;
      let start = start.unwrap_or(post_quantum::find::FIRST_LEDGER);
      if start == 0 || end.is_some_and(|end| end < start) {
        return Err(Error::Usage(
          "post-quantum needs 0 < start <= end".to_owned(),
        ));
      }
      let concurrency = concurrency.unwrap_or(FEW_AT_ONCE).clamp(1, MAX_CONCURRENCY);
      let archive = Archive::new(ARCHIVE_URL)?;
      let store = open().await?;
      post_quantum::follow::follow(store.pool(), &archive, start, end, concurrency).await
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
    "forget" => {
      let delete = match flags {
        [] => false,
        ["--delete"] => true,
        [..] => return Err(Error::Usage(USAGE.to_owned())),
      };
      let folder = PathBuf::from(variable("HISTORY_DIR")?);
      forget::forget(&connect(&variable("DATABASE_URL")?)?, &folder, delete).await
    }
    "figures" if flags.is_empty() => {
      let servers = FALLBACK_URLS.iter().map(|url| Rpc::new(url));
      let servers = Arc::new(Servers::new(servers.collect::<Result<_>>()?));
      let exchange = Exchange::new(url("HORIZON_URL", HORIZON_URL)?)?;
      let list = url("LABELS_URL", LABELS_URL)?;
      let pool = open().await?.pool().clone();
      let ledgers = SingleLedgers::new(Lake::Archive(Archive::new(ARCHIVE_URL)?))?;
      let mut prices = Keeper::new(pool.clone(), Arc::clone(&servers), exchange, list.clone())?;
      let mut recorder = Recorder::new(pool, servers, ledgers, list)?;
      tokio::join!(recorder.keep_recording(), prices.keep_up());
      Ok(())
    }
    "past-figures" => {
      let is_contract = |flag: &&str| flag.starts_with('C');
      let (named, flags): (Vec<&str>, Vec<&str>) = flags.iter().partition(|flag| is_contract(flag));
      let [days] = numbers(&flags, ["days"])?;
      let contracts = named.iter().map(|name| Contract::from_string(name));
      let contracts = contracts.map(|contract| contract.map(|contract| contract.0));
      let contracts: Vec<[u8; 32]> = contracts
        .collect::<std::result::Result<_, _>>()
        .map_err(|error| Error::Usage(format!("contract: {error}")))?;
      let servers = FALLBACK_URLS.iter().map(|url| Rpc::new(url));
      let mut past = Past::new(
        open().await?.pool().clone(),
        Servers::new(servers.collect::<Result<_>>()?),
        SingleLedgers::new(Lake::Archive(Archive::new(ARCHIVE_URL)?))?,
        url("LABELS_URL", LABELS_URL)?,
        url("API_URL", API_URL)?,
      )?;
      past.fill(days.unwrap_or(DEFAULT_DAYS), &contracts).await
    }
    "api" if flags.is_empty() => {
      let pool = connect(&variable("DATABASE_URL")?)?;
      let icons = Icons::new(&setting("HORIZON_URL").unwrap_or(HORIZON_URL.to_owned()))?;
      let listener = listen("127.0.0.1:8082").await?;
      let history = match setting("HISTORY_DIR") {
        Some(folder) => {
          let archive = Lake::Archive(Archive::new(ARCHIVE_URL)?);
          let ledgers = SingleLedgers::new(archive)?;
          Some(Arc::new(History::new(folder.into(), ledgers)))
        }
        None => None,
      };
      let servers = FALLBACK_URLS.iter().map(|url| Rpc::new(url));
      let older = match &history {
        Some(history) => Older::History(Arc::clone(&history.current)),
        None => Older::horizon(url("HORIZON_URL", HORIZON_URL)?)?,
      };
      let ledgers = SingleLedgers::new(Lake::Archive(Archive::new(ARCHIVE_URL)?))?;
      let transactions = Transactions::new(
        Network::Mainnet,
        servers.collect::<Result<_>>()?,
        older,
        ledgers,
      )?;
      let testnet = Testnet::new(
        url("TESTNET_BUCKET_URL", BUCKET_URL)?,
        vec![Rpc::new(TESTNET_RPC_URL)?],
        url("TESTNET_HORIZON_URL", TESTNET_HORIZON_URL)?,
      )?;
      let routes = api::routes(pool, icons, history.clone())
        .merge(api::transaction::routes(Arc::new(transactions)))
        .merge(api::transaction::testnet_routes(Arc::new(testnet)));
      let transfers = match setting("TRANSFERS_DIR") {
        Some(folder) => {
          // the rest of the API does not need them
          match transfers::store::Index::open(Path::new(&folder)) {
            Ok(index) => Some(Arc::new(Transfers::new(index)?)),
            Err(error) => {
              eprintln!("api: no transfers: {error}");
              None
            }
          }
        }
        None => None,
      };
      let routes = match &transfers {
        Some(transfers) => routes.merge(api::transfers::routes(Arc::clone(transfers))),
        None => routes,
      };
      let list = url("LABELS_URL", LABELS_URL)?;
      let names = async {
        if let Some(transfers) = &transfers {
          transfers.keep_names(&list).await;
        }
      };
      let serve = server::serve(listener, routes, Limits::default());
      match history {
        Some(history) => drop(tokio::join!(serve, names, history.current.keep_up())),
        None => drop(tokio::join!(serve, names)),
      }
      Ok(())
    }
    "pages" if flags.is_empty() => {
      let settings = pages::Settings {
        web: variable("WEB_DIR")?.into(),
        list: url("LABELS_URL", LABELS_URL)?,
        horizon: url("HORIZON_URL", HORIZON_URL)?,
      };
      let pool = connect(&variable("DATABASE_URL")?)?;
      let pages = Arc::new(Pages::new(pool, settings)?);
      let listener = listen("127.0.0.1:8094").await?;
      let routes = pages::routes(Arc::clone(&pages));
      tokio::select! {
        () = pages.keep_up_to_date() => {}
        () = server::serve(listener, routes, Limits::default()) => {}
      }
      Ok(())
    }
    "watch" if flags.is_empty() => {
      let pool = connect(&variable("DATABASE_URL")?)?;
      watch::watch(&pool, &variable("ALERT_URL")?).await
    }
    "history" => history::command::run(flags).await,
    "transfers" => transfers::command::run(flags).await,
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

fn url(name: &str, default: &str) -> Result<Url> {
  let given = setting(name).unwrap_or_else(|| default.to_owned());
  Url::parse(&given).map_err(|error| Error::Usage(format!("{name}: {error}")))
}

async fn listen(default: &str) -> Result<TcpListener> {
  let address = listen_address(setting("LISTEN_ADDR"), default);
  let listener = TcpListener::bind(&address)
    .await
    .map_err(|error| Error::Usage(format!("listen on {address}: {error}")))?;
  eprintln!("listening on {address}");
  Ok(listener)
}

// ":8082" is short for that port on every interface
fn listen_address(given: Option<String>, default: &str) -> String {
  match given {
    None => default.to_owned(),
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
  use std::collections::HashSet;
  use std::time::Duration;

  // how many threads share work that blocks them
  fn blocked_threads(command: &str, flags: &[&str]) -> usize {
    let runtime = runtime(command, flags).unwrap();
    let work = || {
      std::thread::sleep(Duration::from_millis(20));
      std::thread::current().id()
    };
    let tasks: Vec<_> = (0..60).map(|_| runtime.spawn_blocking(work)).collect();
    let threads = tasks
      .into_iter()
      .map(|task| runtime.block_on(task).unwrap());
    threads.collect::<HashSet<_>>().len()
  }

  #[test]
  fn only_history_has_a_limit_of_blocked_threads() {
    for flags in [
      ["build", "--separate", "--threads", "3"].as_slice(),
      &["follow", "--requests=128", "--threads=3"],
    ] {
      let threads = blocked_threads("history", flags);
      assert!(threads <= 6, "{threads}");
      let threads = blocked_threads("api", flags);
      assert!(threads > 6, "{threads}");
    }
  }

  #[test]
  fn understands_every_way_to_write_the_address() {
    for (given, wanted) in [
      (None, "127.0.0.1:8082"),
      (Some(":18082"), "[::]:18082"),
      (Some("127.0.0.1:9000"), "127.0.0.1:9000"),
    ] {
      let given = given.map(str::to_owned);
      assert_eq!(listen_address(given, "127.0.0.1:8082"), wanted);
    }
  }
}
