//! The pages of the site for whoever does not run the app: searches, and the
//! programs that show what a shared link leads to.
//!
//! Every answer is the released `index.html` with the head of the page that was
//! asked for, and with its facts where the app will be. What cannot be filled
//! in is no answer, and then the web server sends that file as it is. Nothing
//! waits long, and what is not known in time is left out.

mod address;
mod card;
mod drawing;
#[cfg(test)]
mod examples;
mod face;
mod facts;
mod gallery;
mod horizon;
mod html;
mod index;
mod letters;
pub(crate) mod list;
mod operation;
mod sitemap;
mod texts;
mod words;

use std::path::PathBuf;
use std::sync::{Arc, PoisonError, RwLock};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, HOST, USER_AGENT};
use axum::http::{HeaderMap, HeaderName, StatusCode, Uri};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use deadpool_postgres::Pool;
use reqwest::{Client, Url};
use tokio::sync::Semaphore;
use tokio::time::{sleep, timeout};

use crate::error::Result;
use crate::remote;
use address::{Asked, Network, Place, pictured};
use facts::{Known, Page};
use gallery::{Gallery, Picture};
use horizon::{Fact, Horizon, Question};
use index::{Index, Numbers, Use};
use list::List;

const RENEWED: Duration = Duration::from_secs(600);
const RENEWED_WITHOUT_LIST: Duration = Duration::from_secs(30);
const PATIENCE: Duration = Duration::from_millis(150);
/// The programs that show links ask once and keep the answer for days.
const PATIENCE_FOR_PREVIEWS: Duration = Duration::from_millis(1500);
const PATIENCE_FOR_PICTURES: Duration = Duration::from_millis(1800);
/// A quarter of all connections, so that nobody else waits for one.
const MOST_WAITING: usize = 64;

/// What the programs that show links call themselves.
const PREVIEWS: [&str; 17] = [
  "twitterbot",
  "facebookexternalhit",
  "facebot",
  "whatsapp",
  "slackbot",
  "slack-imgproxy",
  "discordbot",
  "telegrambot",
  "linkedinbot",
  "redditbot",
  "skypeuripreview",
  "pinterestbot",
  "mastodon/",
  "bluesky cardyb",
  "viber",
  "iframely",
  "embedly",
];

pub struct Settings {
  /// Where the released site lies.
  pub web: PathBuf,
  /// Where the public list of names lies.
  pub list: Url,
  pub horizon: Url,
}

pub struct Pages {
  settings: Settings,
  client: Client,
  list: RwLock<Option<Arc<List>>>,
  index: Index,
  horizon: Horizon,
  gallery: Gallery,
  /// Places for those who wait until something is found out.
  waiting: Semaphore,
}

/// All that is known about a page at the moment it is asked for.
struct Gathered {
  asked: Asked,
  list: Arc<List>,
  numbers: Arc<Numbers>,
  used: Option<Use>,
  fact: Option<Arc<Fact>>,
}

impl Gathered {
  fn known(&self) -> Known<'_> {
    Known {
      list: &self.list,
      numbers: &self.numbers,
      used: self.used.as_ref(),
      fact: self.fact.as_deref(),
    }
  }
}

impl Pages {
  pub fn new(pool: Pool, settings: Settings) -> Result<Self> {
    let client = Client::builder()
      .user_agent(remote::USER_AGENT)
      .timeout(Duration::from_secs(20))
      .build()?;
    Ok(Self {
      gallery: Gallery::new(client.clone()),
      client,
      list: RwLock::default(),
      index: Index::new(pool),
      horizon: Horizon::new(&settings.horizon)?,
      waiting: Semaphore::new(MOST_WAITING),
      settings,
    })
  }

  /// Renews what every page needs, for as long as the caller lets it.
  pub async fn keep_up_to_date(&self) {
    loop {
      self.renew().await;
      let is_read = self.list().is_some();
      sleep(if is_read {
        RENEWED
      } else {
        RENEWED_WITHOUT_LIST
      })
      .await;
    }
  }

  /// Reads the list and counts its contracts. After an error the last ones stay.
  pub async fn renew(&self) {
    match List::fetch(&self.client, &self.settings.list).await {
      Ok(list) => {
        let mut known = self.list.write().unwrap_or_else(PoisonError::into_inner);
        *known = Some(Arc::new(list));
      }
      Err(error) => eprintln!("pages: {error}"),
    }
    let list = self.list().unwrap_or_default();
    let contracts = list.names.keys().filter(|address| address.starts_with('C'));
    if let Err(error) = self.index.renew(contracts).await {
      eprintln!("pages: numbers of contracts: {error}");
    }
  }

  fn list(&self) -> Option<Arc<List>> {
    let known = self.list.read().unwrap_or_else(PoisonError::into_inner);
    known.clone()
  }

  // None as long as the list was not read, because nobody can say then whether
  // an address was reported
  async fn gather(&self, asked: Asked, is_preview: bool) -> Option<Gathered> {
    // the other networks have no list and no index
    if asked.network != Network::Mainnet {
      return Some(Gathered {
        asked,
        list: Arc::default(),
        numbers: Arc::default(),
        used: None,
        fact: None,
      });
    }
    let (list, numbers) = (self.list()?, self.index.numbers());
    let place = texts::settled(asked.place, &list);
    // who comes when enough others wait gets what is known already
    let waiting = self.waiting.try_acquire();
    let may_ask = waiting.is_ok();
    let found = async {
      if let Place::Contract(address) = &place {
        let is_counted = numbers.uses.contains_key(address);
        let used = if is_counted {
          None
        } else {
          self.index.use_of(address, may_ask).await
        };
        return (used, None);
      }
      (None, self.fact(&place, may_ask && is_preview).await)
    };
    let patience = if is_preview {
      PATIENCE_FOR_PREVIEWS
    } else {
      PATIENCE
    };
    let (used, fact) = timeout(patience, found).await.unwrap_or_default();
    Some(Gathered {
      asked: Asked { place, ..asked },
      list,
      numbers,
      used,
      fact,
    })
  }

  async fn page(&self, asked: Asked, is_preview: bool) -> Option<String> {
    let gathered = self.gather(asked, is_preview).await?;
    let (head, facts) = Page::new(&gathered.asked, &gathered.known()).write();
    // read anew each time, because a release puts another one there. It is
    // small, and the system has it in memory
    let page = std::fs::read_to_string(self.settings.web.join("index.html")).ok()?;
    html::fill(&page, &head, &facts)
  }

  // the picture, and whether it says all that the one of this version does
  async fn picture(&self, asked: Asked, version: &str) -> Option<(Bytes, bool)> {
    // whoever loads one shows a link, also under the name of a browser
    let gathered = self.gather(asked, true).await?;
    let card = Page::new(&gathered.asked, &gathered.known()).card()?;
    let is_same = card.version() == version;
    let Picture { png, is_complete } = self.gallery.picture(card).await?;
    Some((png, is_same && is_complete))
  }

  async fn fact(&self, place: &Place, may_ask: bool) -> Option<Arc<Fact>> {
    let question = match place {
      Place::Transaction(hash) => Question::Transaction(hash.clone()),
      Place::Account(address) => Question::Account(address::base_of(address)),
      Place::Token(token) => Question::Token(token.clone()),
      Place::Ledger(sequence) => Question::Ledger(*sequence),
      Place::Home
      | Place::Contracts
      | Place::PostQuantum
      | Place::Projects(_)
      | Place::Project(_)
      | Place::Contract(_)
      | Place::Xlm
      | Place::TokensNamed(_)
      | Place::TransactionAt(_)
      | Place::Secret(_)
      | Place::Invalid(_)
      | Place::Unknown => return None,
    };
    self.horizon.fact(question, may_ask).await
  }
}

pub fn routes(pages: Arc<Pages>) -> Router {
  Router::new()
    .route("/sitemap.xml", get(show_sitemap))
    .route("/preview/{*page}", get(show_picture))
    .fallback_service(get(show_page).with_state(Arc::clone(&pages)))
    .with_state(pages)
}

fn text_of(headers: &HeaderMap, name: HeaderName) -> &str {
  let value = headers.get(name).map(|value| value.to_str());
  value.and_then(std::result::Result::ok).unwrap_or_default()
}

fn is_preview(headers: &HeaderMap) -> bool {
  let agent = text_of(headers, USER_AGENT).to_ascii_lowercase();
  PREVIEWS.iter().any(|name| agent.contains(name))
}

fn not_ready() -> Response {
  (StatusCode::SERVICE_UNAVAILABLE, "not ready").into_response()
}

async fn show_page(State(pages): State<Arc<Pages>>, headers: HeaderMap, uri: Uri) -> Response {
  let asked = Asked::read(text_of(&headers, HOST), uri.path(), uri.query());
  let page = pages.page(asked, is_preview(&headers)).await;
  page.map_or_else(not_ready, |page| Html(page).into_response())
}

async fn show_picture(State(pages): State<Arc<Pages>>, headers: HeaderMap, uri: Uri) -> Response {
  let page = pictured(uri.path()).unwrap_or_default();
  let asked = Asked::read(text_of(&headers, HOST), page, None);
  let version = uri.query().and_then(|query| query.strip_prefix("v="));
  let picture = pages.picture(asked, version.unwrap_or_default());
  let picture = timeout(PATIENCE_FOR_PICTURES, picture).await;
  let Ok(Some((png, is_the_one))) = picture else {
    return not_ready();
  };
  // another one than its address says may lack a warning
  let kept = if is_the_one {
    "public, max-age=86400"
  } else {
    "public, max-age=60"
  };
  let kind = [(CONTENT_TYPE, "image/png"), (CACHE_CONTROL, kept)];
  (kind, png).into_response()
}

async fn show_sitemap(State(pages): State<Arc<Pages>>, headers: HeaderMap) -> Response {
  let asked = Asked::read(text_of(&headers, HOST), "/", None);
  let Some(list) = pages.list() else {
    return not_ready();
  };
  let kind = [(CONTENT_TYPE, "application/xml; charset=utf-8")];
  (kind, sitemap::write(asked.network, &list)).into_response()
}

#[cfg(test)]
mod tests {
  use super::examples::{asked, cases, list};
  use super::*;
  use crate::pages::index::Numbers;
  use crate::store::connect;
  use serde_json::{Value, json};

  #[test]
  fn the_head_of_each_page_is_that_of_the_app() {
    let (cases, list, nothing) = (cases(), list(), List::default());
    let pages = cases["pages"].as_array().unwrap();
    assert!(pages.len() > 60);
    for case in pages {
      let path = case["path"].as_str().unwrap();
      let of_network = if path.contains("network=") {
        &nothing
      } else {
        &list
      };
      let known = Known {
        list: of_network,
        numbers: &Numbers::default(),
        used: None,
        fact: None,
      };
      let (head, _) = Page::new(&asked(path, of_network), &known).write();
      assert_eq!(head.title, case["title"], "{path}");
      let of_the_site = "Explore Stellar and Soroban on-chain: transactions, accounts, assets, smart contracts, and ledgers, on mainnet, testnet, and futurenet.";
      let description = case.get("description").and_then(Value::as_str);
      assert_eq!(
        head.description,
        description.unwrap_or(of_the_site),
        "{path}"
      );
      let canonical = case.get("canonical").and_then(Value::as_str);
      assert_eq!(
        head.is_public.then_some(head.url.as_str()),
        canonical,
        "{path}"
      );
    }
  }

  #[test]
  fn an_operation_is_told_as_in_the_app() {
    let (cases, list) = (cases(), list());
    let operations = cases["operations"].as_array().unwrap();
    assert!(operations.len() > 40);
    for case in operations {
      let others = case.get("others").and_then(Value::as_u64).unwrap_or(0);
      let fact = Fact::Transaction {
        did: operation::sentence(&case["record"], others).unwrap(),
        succeeded: true,
        ledger: 5,
        closed_at: "2026-12-28T02:45:10Z".parse().unwrap(),
        memo: None,
      };
      let known = Known {
        list: &list,
        numbers: &Numbers::default(),
        used: None,
        fact: Some(&fact),
      };
      let hash = format!("/tx/{}", "ab".repeat(32));
      let (head, _) = Page::new(&asked(&hash, &list), &known).write();
      let says = case["says"].as_str().unwrap();
      let end = "The transaction succeeded on Dec 28, 2026, 02:45 UTC.";
      assert_eq!(head.description, format!("{says}. {end}"));
    }
  }

  #[tokio::test]
  async fn a_picture_without_its_logo_does_not_say_all() {
    let nowhere = Url::parse("https://127.0.0.1:1").unwrap();
    let settings = Settings {
      web: PathBuf::new(),
      list: nowhere.clone(),
      horizon: nowhere.clone(),
    };
    let pool = connect("postgres://nobody@127.0.0.1:1/none").unwrap();
    let pages = Pages::new(pool, settings).unwrap();
    let mut names = cases()["list"].clone();
    names["projects"][0]["logo"] = json!(format!("{nowhere}bank.png"));
    let names = List::read(names.to_string().as_bytes(), &nowhere).unwrap();
    *pages.list.write().unwrap() = Some(Arc::new(names));
    for (project, says_all) in [("big-bank", false), ("swap", true)] {
      let path = format!("/project/{project}");
      let asked = Asked::read("soroscan.io", &path, None);
      let gathered = pages.gather(asked.clone(), true).await.unwrap();
      let card = Page::new(&gathered.asked, &gathered.known()).card();
      let version = card.unwrap().version();
      let (_, is_the_one) = pages.picture(asked, &version).await.unwrap();
      assert_eq!(is_the_one, says_all, "{project}");
    }
  }

  #[test]
  fn knows_the_programs_that_show_links() {
    for (agent, wanted) in [
      ("Twitterbot/1.0", true),
      (
        "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
        true,
      ),
      (
        "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
        true,
      ),
      (
        "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
        true,
      ),
      ("TelegramBot (like TwitterBot)", true),
      ("WhatsApp/2.23.20.0", true),
      (
        "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient)",
        true,
      ),
      ("Mozilla/5.0 (compatible; Googlebot/2.1)", false),
      (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0",
        false,
      ),
      ("", false),
    ] {
      let mut headers = HeaderMap::new();
      headers.insert(USER_AGENT, agent.parse().unwrap());
      assert_eq!(is_preview(&headers), wanted, "{agent}");
    }
    assert!(!is_preview(&HeaderMap::new()));
  }
}
