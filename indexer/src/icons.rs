use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::body::Bytes;
use jiff::{SignedDuration, Timestamp};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Request, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::remote::{USER_AGENT, read_limited};

const MAX_TOML_BYTES: usize = 100 * 1024; // the size SEP-1 itself allows
const MAX_IMAGE_BYTES: usize = 512 * 1024;
// issuer-written text flows into responses, so it is kept label-sized
const MAX_NAME_CHARS: usize = 64;
const MAX_DESCRIPTION_CHARS: usize = 400;
const FOUND_TTL: SignedDuration = SignedDuration::from_hours(24);
const MISSING_TTL: SignedDuration = SignedDuration::from_hours(1);
const CACHE_BUDGET: usize = 128 * 1024 * 1024;
// a floor per entry, so the budget also bounds the number of cached misses
const ENTRY_OVERHEAD: usize = 256;
const MAX_LISTED: usize = 1000;
const MAX_REDIRECTS: usize = 5;
const TOTAL_TIMEOUT: Duration = Duration::from_secs(8);
// a dead issuer domain should cost the first viewer seconds, not the full
// client timeout for each step
const STEP_TIMEOUT: Duration = Duration::from_secs(4);

const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

// assets whose on-chain home domain serves no stellar.toml while the issuer
// keeps one elsewhere. Every entry names an issuer-operated domain, verified
// by hand: Circle moved its home domain without moving the toml off centre.io
const DOMAIN_OVERRIDES: [(&str, &str); 1] = [(
  "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  "centre.io",
)];

#[derive(Debug, Clone, Default)]
struct Entry {
  image: Option<Image>,
  domain: String,
  name: String,
  description: String,
  fetched_at: Timestamp,
}

#[derive(Debug, Clone)]
pub struct Image {
  pub body: Bytes,
  pub content_type: &'static str,
}

impl Entry {
  fn size(&self) -> usize {
    let image = self.image.as_ref().map_or(0, |image| image.body.len());
    [
      ENTRY_OVERHEAD,
      image,
      self.domain.len(),
      self.name.len(),
      self.description.len(),
    ]
    .into_iter()
    .fold(0, usize::saturating_add)
  }
}

/// What an issuer publishes about one of its assets.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Meta {
  #[serde(skip_serializing_if = "String::is_empty")]
  pub name: String,
  #[serde(skip_serializing_if = "String::is_empty")]
  pub description: String,
  pub domain: String,
  pub icon: bool,
}

/// One cache entry, for operators.
#[derive(Debug, Serialize)]
pub struct CachedIcon {
  pub code: String,
  pub issuer: String,
  #[serde(skip_serializing_if = "String::is_empty")]
  pub domain: String,
  #[serde(skip_serializing_if = "String::is_empty")]
  pub name: String,
  pub found: bool,
  pub bytes: usize,
  pub fetched_at: Timestamp,
}

#[derive(Default)]
struct Cache {
  entries: HashMap<String, Entry>,
  order: VecDeque<String>, // oldest first
  bytes: usize,
}

impl Cache {
  fn get(&self, key: &str) -> Option<Entry> {
    let entry = self.entries.get(key)?;
    let ttl = if entry.image.is_some() {
      FOUND_TTL
    } else {
      MISSING_TTL
    };
    (Timestamp::now().duration_since(entry.fetched_at) <= ttl).then(|| entry.clone())
  }

  fn put(&mut self, key: &str, entry: Entry, budget: usize) {
    self.bytes = self.bytes.saturating_add(entry.size());
    match self.entries.insert(key.to_owned(), entry) {
      Some(old) => self.bytes = self.bytes.saturating_sub(old.size()),
      None => self.order.push_back(key.to_owned()),
    }
    while self.bytes > budget
      && let Some(oldest) = self.order.pop_front()
    {
      if let Some(evicted) = self.entries.remove(&oldest) {
        self.bytes = self.bytes.saturating_sub(evicted.size());
      }
    }
  }
}

/// Sends the requests that find an icon. The service uses a guarded client.
pub trait Web: Send + Sync {
  fn send(&self, request: Request) -> impl Future<Output = reqwest::Result<Response>> + Send;
}

impl Web for Client {
  fn send(&self, request: Request) -> impl Future<Output = reqwest::Result<Response>> + Send {
    self.execute(request)
  }
}

/// Resolves and caches token identity over SEP-1: the issuer account names a
/// home domain, whose stellar.toml names the image and the official name.
/// Viewers never talk to issuer hosts themselves.
pub struct Icons<W = Client> {
  web: W,
  horizon_url: String,
  cache: Mutex<Cache>,
  in_flight: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

// "says nothing about the asset": a rate limit, a timeout or a dropped
// connection. It reaches the caller and is never cached
enum Step<T> {
  Known(T),
  Nothing,
}

#[derive(Deserialize)]
struct Account {
  #[serde(default)]
  home_domain: String,
}

impl Icons {
  pub fn new(horizon_url: &str) -> Result<Self> {
    Ok(Self::with(guarded_client()?, horizon_url))
  }
}

impl<W: Web> Icons<W> {
  fn with(web: W, horizon_url: &str) -> Self {
    Self {
      web,
      horizon_url: horizon_url.trim_end_matches('/').to_owned(),
      cache: Mutex::default(),
      in_flight: Mutex::default(),
    }
  }

  pub async fn image(&self, code: &str, issuer: &str) -> Result<Option<Image>> {
    Ok(self.resolved(code, issuer).await?.image)
  }

  /// None unless the home domain of the issuer lists the asset.
  pub async fn meta(&self, code: &str, issuer: &str) -> Result<Option<Meta>> {
    let entry = self.resolved(code, issuer).await?;
    if entry.domain.is_empty() {
      return Ok(None);
    }
    Ok(Some(Meta {
      icon: entry.image.is_some(),
      name: entry.name,
      description: entry.description,
      domain: entry.domain,
    }))
  }

  /// The newest cache entries, at most a thousand.
  pub fn cached(&self) -> Vec<CachedIcon> {
    let cache = lock(&self.cache);
    let newest = cache.order.iter().rev().take(MAX_LISTED);
    newest
      .filter_map(|key| {
        let entry = cache.entries.get(key)?;
        let (code, issuer) = key.split_once(':')?;
        Some(CachedIcon {
          code: code.to_owned(),
          issuer: issuer.to_owned(),
          domain: entry.domain.clone(),
          name: entry.name.clone(),
          found: entry.image.is_some(),
          bytes: entry.image.as_ref().map_or(0, |image| image.body.len()),
          fetched_at: entry.fetched_at,
        })
      })
      .collect()
  }

  // requests for the same asset wait for the first one and share its answer
  async fn resolved(&self, code: &str, issuer: &str) -> Result<Entry> {
    let key = format!("{code}:{issuer}");
    if let Some(entry) = lock(&self.cache).get(&key) {
      return Ok(entry);
    }
    let turn = Arc::clone(lock(&self.in_flight).entry(key.clone()).or_default());
    let result = {
      let _turn = turn.lock().await;
      let cached = lock(&self.cache).get(&key);
      match cached {
        Some(entry) => Ok(entry),
        None => self.resolve(&key, issuer, code).await.inspect(|entry| {
          lock(&self.cache).put(&key, entry.clone(), CACHE_BUDGET);
        }),
      }
    };
    drop(turn);
    lock(&self.in_flight).retain(|_, turn| Arc::strong_count(turn) > 1);
    result
  }

  async fn resolve(&self, key: &str, issuer: &str, code: &str) -> Result<Entry> {
    let mut entry = Entry {
      fetched_at: Timestamp::now(),
      ..Entry::default()
    };
    let known = DOMAIN_OVERRIDES.iter().find(|(asset, _)| *asset == key);
    let domain = match known {
      Some((_, domain)) => {
        entry.domain = (*domain).to_owned(); // checked by hand, toml or not
        (*domain).to_owned()
      }
      None => match self.home_domain(issuer).await? {
        Step::Known(domain) => domain,
        Step::Nothing => return Ok(entry),
      },
    };
    if !is_domain(&domain) {
      return Ok(entry);
    }
    let url = format!("https://{domain}/.well-known/stellar.toml");
    let Step::Known(text) = self.fetch(&url, MAX_TOML_BYTES, |_| true).await? else {
      return Ok(entry);
    };
    // an issuer can name any domain, so only a domain that names it back counts
    let Some(currency) = currency_of(&String::from_utf8_lossy(&text.0), code, issuer) else {
      return Ok(entry);
    };
    entry.domain = domain;
    entry.name = clean(&currency.name, MAX_NAME_CHARS);
    entry.description = clean(&currency.description, MAX_DESCRIPTION_CHARS);
    if !currency.image.starts_with("https://") {
      return Ok(entry);
    }
    let accepted = |content_type: &str| image_type(content_type).is_some();
    if let Step::Known((body, content_type)) = self
      .fetch(&currency.image, MAX_IMAGE_BYTES, accepted)
      .await?
      && let Some(content_type) = image_type(&content_type)
    {
      entry.image = Some(Image {
        body: body.into(),
        content_type,
      });
    }
    Ok(entry)
  }

  async fn home_domain(&self, issuer: &str) -> Result<Step<String>> {
    let url = format!("{}/accounts/{issuer}", self.horizon_url);
    let url = Url::parse(&url).map_err(|_| Error::Usage(format!("{url} is not a url")))?;
    let mut request = Request::new(Method::GET, url);
    let json = HeaderValue::from_static("application/json");
    request.headers_mut().insert(ACCEPT, json);
    let response = self.web.send(request).await?;
    let status = response.status();
    // these are about our traffic, not about the issuer
    let ours = [StatusCode::TOO_MANY_REQUESTS, StatusCode::REQUEST_TIMEOUT];
    if status.is_client_error() && !ours.contains(&status) {
      return Ok(Step::Nothing);
    }
    let response = response.error_for_status()?;
    let Some(body) = read_limited(response, MAX_TOML_BYTES).await? else {
      return Ok(Step::Nothing);
    };
    let account: Account = serde_json::from_slice(&body)?;
    if account.home_domain.is_empty() {
      return Ok(Step::Nothing);
    }
    Ok(Step::Known(account.home_domain))
  }

  // a host that cannot be reached or refuses is an answer about the issuer; a
  // body that breaks off is not
  async fn fetch(
    &self,
    url: &str,
    limit: usize,
    accepts: impl Fn(&str) -> bool,
  ) -> Result<Step<(Vec<u8>, String)>> {
    let Ok(url) = Url::parse(url) else {
      return Ok(Step::Nothing);
    };
    if !has_public_host(&url) {
      return Ok(Step::Nothing);
    }
    let mut request = Request::new(Method::GET, url);
    *request.timeout_mut() = Some(STEP_TIMEOUT);
    let Ok(response) = self.web.send(request).await else {
      return Ok(Step::Nothing);
    };
    let content_type = response
      .headers()
      .get(CONTENT_TYPE)
      .and_then(|value| value.to_str().ok())
      .unwrap_or_default()
      .to_owned();
    if response.status() != StatusCode::OK || !accepts(&content_type) {
      return Ok(Step::Nothing);
    }
    Ok(match read_limited(response, limit).await? {
      Some(body) => Step::Known((body, content_type)),
      None => Step::Nothing,
    })
  }
}

// the cache holds no half-made state, so a panic elsewhere does not spoil it
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn image_type(header: &str) -> Option<&'static str> {
  let wanted = header.split(';').next().unwrap_or_default().trim();
  IMAGE_TYPES.into_iter().find(|known| *known == wanted)
}

// issuers decide which hosts are fetched, so every name is resolved here and
// private addresses are dropped, also after a redirect: the service must never
// become a way to reach hosts behind this server
fn guarded_client() -> Result<Client> {
  let redirects = Policy::custom(|attempt| {
    if attempt.previous().len() > MAX_REDIRECTS || !has_public_host(attempt.url()) {
      return attempt.stop();
    }
    attempt.follow()
  });
  Ok(
    Client::builder()
      .user_agent(USER_AGENT)
      .timeout(TOTAL_TIMEOUT)
      .redirect(redirects)
      .no_proxy()
      .dns_resolver(Arc::new(PublicOnly))
      .build()?,
  )
}

struct PublicOnly;

impl Resolve for PublicOnly {
  fn resolve(&self, name: Name) -> Resolving {
    Box::pin(async move {
      let found = tokio::net::lookup_host((name.as_str(), 0)).await?;
      let public: Vec<SocketAddr> = found.filter(|address| is_public(address.ip())).collect();
      if public.is_empty() {
        return Err("address is not a public host".into());
      }
      let addresses: Addrs = Box::new(public.into_iter());
      Ok(addresses)
    })
  }
}

// a literal address in the url never reaches the resolver. Other ports are
// refused because a firewall may hide what listens there on this server's own
// public address
fn has_public_host(url: &Url) -> bool {
  let Some(host) = url.host_str() else {
    return false;
  };
  if url.port().is_some() {
    return false; // the usual port of a scheme counts as none
  }
  let literal = host.trim_start_matches('[').trim_end_matches(']');
  literal.parse::<IpAddr>().map_or(true, is_public)
}

fn is_public(address: IpAddr) -> bool {
  match address {
    IpAddr::V4(address) => is_public_v4(address),
    IpAddr::V6(address) => is_public_v6(address),
  }
}

fn is_public_v4(address: Ipv4Addr) -> bool {
  let [first, second, third, _] = address.octets();
  let reserved = first == 0
    || first >= 224
    || (first == 100 && (64..128).contains(&second)) // shared by carriers
    || (first == 198 && (second == 18 || second == 19)) // benchmarks
    || (first == 192 && second == 0 && third == 0);
  !(reserved || address.is_private() || address.is_loopback() || address.is_link_local())
}

fn is_public_v6(address: Ipv6Addr) -> bool {
  if let Some(inner) = address.to_ipv4_mapped() {
    return is_public_v4(inner);
  }
  // only this block is handed out for the public internet; 2002::/16 carries
  // an IPv4 address inside, which could be a private one
  let [first, ..] = address.segments();
  (0x2000..0x4000).contains(&first) && first != 0x2002
}

// lowercase labels of letters, digits and inner hyphens, at least two of them
fn is_domain(text: &str) -> bool {
  let label = |label: &str| {
    !label.is_empty()
      && !label.starts_with('-')
      && !label.ends_with('-')
      && label
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
  };
  text.len() <= 253 && text.contains('.') && text.split('.').all(label)
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct Currency {
  name: String,
  description: String,
  image: String,
}

// a tolerant line parser: real files disagree on spacing and quoting, and one
// malformed section must not cost the entries after it. The first matching
// section with an image wins, otherwise the first matching section
fn currency_of(text: &str, code: &str, issuer: &str) -> Option<Currency> {
  let mut best: Option<Currency> = None;
  let mut current: Option<Section> = None;
  for line in text.lines().map(str::trim).chain(["["]) {
    if line.starts_with('[') {
      if let Some(section) = current.take()
        && section.code == code
        && section.issuer == issuer
      {
        if !section.currency.image.is_empty() {
          return Some(section.currency);
        }
        best.get_or_insert(section.currency);
      }
      if line.replace(' ', "") == "[[CURRENCIES]]" {
        current = Some(Section::default());
      }
      continue;
    }
    if let (Some(section), Some((key, value))) = (&mut current, line.split_once('=')) {
      let value = unquote(value).to_owned();
      match key.trim().to_ascii_lowercase().as_str() {
        "code" => section.code = value,
        "issuer" => section.issuer = value,
        "name" => section.currency.name = value,
        "desc" => section.currency.description = value,
        "image" => section.currency.image = value,
        _ => {}
      }
    }
  }
  best
}

#[derive(Default)]
struct Section {
  code: String,
  issuer: String,
  currency: Currency,
}

fn unquote(value: &str) -> &str {
  let value = value.trim();
  ['"', '\'']
    .into_iter()
    .find_map(|quote| value.strip_prefix(quote)?.strip_suffix(quote))
    .unwrap_or(value)
}

// drops control, direction-changing and zero-width characters: the text is
// written by the issuer and ends up in a browser
fn clean(value: &str, max_chars: usize) -> String {
  let kept: String = value
    .chars()
    .filter(|character| {
      !character.is_control()
        && !matches!(
          character,
          '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'
        )
    })
    .take(max_chars)
    .collect();
  kept.trim().to_owned()
}

#[cfg(test)]
pub mod fake {
  use super::*;
  use std::sync::atomic::{AtomicU32, Ordering};

  pub const ISSUER: &str = "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA";
  pub const TOML: &str = "[[CURRENCIES]]\ncode = \"AQUA\"\nissuer = \"GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA\"\n\
    name = \"Aquarius\"\ndesc = \"the aqua token\"\nimage = \"https://a.example/icon.png\"";

  /// Plays Horizon, the issuer's site and its image host.
  pub struct FakeWeb {
    pub horizon_status: u16,
    pub home_domain: &'static str,
    pub toml: &'static str,
    pub image_type: &'static str,
    pub horizon_hits: AtomicU32,
    pub toml_hits: AtomicU32,
  }

  impl Default for FakeWeb {
    fn default() -> Self {
      Self {
        horizon_status: 200,
        home_domain: "aqua.network",
        toml: TOML,
        image_type: "image/png",
        horizon_hits: AtomicU32::new(0),
        toml_hits: AtomicU32::new(0),
      }
    }
  }

  impl Web for FakeWeb {
    async fn send(&self, request: Request) -> reqwest::Result<Response> {
      let url = request.url().as_str();
      let (status, kind, body) = if url.starts_with("https://horizon.example/accounts/") {
        self.horizon_hits.fetch_add(1, Ordering::Relaxed);
        let body = format!("{{\"home_domain\": \"{}\"}}", self.home_domain);
        (self.horizon_status, "application/json", body)
      } else if url.ends_with("/.well-known/stellar.toml") {
        self.toml_hits.fetch_add(1, Ordering::Relaxed);
        (200, "text/plain", self.toml.to_owned())
      } else {
        assert_eq!(url, "https://a.example/icon.png");
        (200, self.image_type, "png-bytes".to_owned())
      };
      let answer = http::Response::builder().status(status);
      let answer = answer.header(CONTENT_TYPE, kind).body(body).unwrap();
      Ok(answer.into())
    }
  }

  pub fn icons(web: FakeWeb) -> Icons<FakeWeb> {
    Icons::with(web, "https://horizon.example/")
  }
}

#[cfg(test)]
mod tests {
  use super::fake::{FakeWeb, icons};
  use super::*;
  use std::sync::atomic::Ordering;

  const ISSUER: &str = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

  #[test]
  fn refuses_every_address_that_is_not_public() {
    for address in [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
      "64:ff9b::a00:1",
      "2002:a00:1::",
      "fe80::1",
      "fc00::1",
      "ff02::1",
    ] {
      assert!(!is_public(address.parse().unwrap()), "{address}");
    }
    for address in ["1.1.1.1", "100.128.0.1", "2606:4700::1111"] {
      assert!(is_public(address.parse().unwrap()), "{address}");
    }
  }

  #[test]
  fn refuses_urls_that_spell_a_private_address() {
    for url in [
      "https://127.0.0.1/a",
      "https://2130706433/a",
      "https://0x7f.1/a",
      "https://[::1]/a",
      "https://[::ffff:127.0.0.1]/a",
      "https://stellar.org:8443/a",
      "http://stellar.org:5432/a",
    ] {
      assert!(!has_public_host(&Url::parse(url).unwrap()), "{url}");
    }
    for url in ["https://stellar.org", "https://stellar.org:443/a"] {
      assert!(has_public_host(&Url::parse(url).unwrap()), "{url}");
    }
  }

  #[tokio::test]
  async fn a_name_for_this_machine_is_refused() {
    let icons = Icons::new("https://horizon.stellar.org").unwrap();
    let answer = icons.web.get("http://localhost:1/").send().await;
    let error = format!("{:?}", answer.unwrap_err());
    assert!(error.contains("not a public host"), "{error}");
  }

  #[test]
  fn reads_the_matching_currency() {
    let text = format!(
      "[DOCUMENTATION]\nNAME=\"wrong\"\n[[CURRENCIES]]\ncode='EURC'\nissuer=\"{ISSUER}\"\nname=\"other\"\n\
       [[ CURRENCIES ]]\n# note\ncode = \"USDC\"\nissuer = \"{ISSUER}\"\nname = \"No image\"\n\
       [[CURRENCIES]]\ncode=USDC\nissuer={ISSUER}\nname=\"USD Coin\"\ndesc=\"a = b\"\nimage=\"https://x.io/a.png\""
    );
    let found = currency_of(&text, "USDC", ISSUER).unwrap();
    assert_eq!(found.name, "USD Coin");
    assert_eq!(found.description, "a = b");
    assert_eq!(found.image, "https://x.io/a.png");
    assert_eq!(currency_of(&text, "EURC", ISSUER).unwrap().name, "other");
    assert_eq!(currency_of(&text, "NONE", ISSUER), None);
  }

  #[test]
  fn cleans_and_shortens_issuer_text() {
    assert_eq!(clean(" a\u{202e}b\u{200b}\u{0}c\u{85}\u{feff} ", 64), "abc");
    assert_eq!(clean("abcdef", 3), "abc");
  }

  #[test]
  fn recognizes_domains() {
    for domain in ["centre.io", "a-b.example.com", "Circle.com"] {
      assert!(is_domain(domain), "{domain}");
    }
    for domain in [
      "localhost",
      "a..b",
      "-a.io",
      "a.io/path",
      "a.io:80",
      "user@a.io",
      "",
      ".",
    ] {
      assert!(!is_domain(domain), "{domain}");
    }
  }

  #[test]
  fn the_cache_stays_inside_its_budget() {
    let mut cache = Cache::default();
    let entry = Entry {
      fetched_at: Timestamp::now(),
      ..Entry::default()
    };
    for key in ["a:1", "b:1", "c:1", "c:1"] {
      cache.put(key, entry.clone(), ENTRY_OVERHEAD * 2);
    }
    assert!(cache.get("a:1").is_none());
    assert!(cache.get("b:1").is_some() && cache.get("c:1").is_some());
    assert_eq!(cache.bytes, ENTRY_OVERHEAD * 2);
    assert_eq!(cache.order.len(), 2);
  }

  #[tokio::test]
  async fn finds_an_icon_once_and_then_serves_it_from_the_cache() {
    let icons = icons(FakeWeb::default());
    for _ in 0..2 {
      let image = icons.image("AQUA", fake::ISSUER).await.unwrap().unwrap();
      assert_eq!(image.body.as_ref(), b"png-bytes");
      assert_eq!(image.content_type, "image/png");
    }
    let meta = icons.meta("AQUA", fake::ISSUER).await.unwrap().unwrap();
    assert_eq!(
      serde_json::to_value(&meta).unwrap(),
      serde_json::json!({
        "name": "Aquarius",
        "description": "the aqua token",
        "domain": "aqua.network",
        "icon": true,
      })
    );
    assert_eq!(icons.web.toml_hits.load(Ordering::Relaxed), 1);
  }

  #[tokio::test]
  async fn a_missing_icon_is_remembered_and_still_names_the_domain() {
    let icons = icons(FakeWeb {
      toml: "[[CURRENCIES]]\ncode = \"AQUA\"\nissuer = \"GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA\"",
      ..FakeWeb::default()
    });
    for _ in 0..2 {
      let image = icons.image("AQUA", fake::ISSUER).await.unwrap();
      assert!(image.is_none());
    }
    let meta = icons.meta("AQUA", fake::ISSUER).await.unwrap().unwrap();
    assert_eq!((meta.domain.as_str(), meta.icon), ("aqua.network", false));
    assert_eq!(icons.web.toml_hits.load(Ordering::Relaxed), 1);
  }

  #[tokio::test]
  async fn a_domain_that_does_not_list_the_asset_is_not_named() {
    for toml in [
      "",
      "[[CURRENCIES]]\ncode = \"AQUA\"\nissuer = \"someone else\"",
    ] {
      let icons = icons(FakeWeb {
        toml,
        ..FakeWeb::default()
      });
      for _ in 0..2 {
        assert!(icons.meta("AQUA", fake::ISSUER).await.unwrap().is_none());
      }
      assert_eq!(icons.web.toml_hits.load(Ordering::Relaxed), 1);
    }
  }

  #[tokio::test]
  async fn an_issuer_without_a_domain_has_nothing() {
    let icons = icons(FakeWeb {
      home_domain: "",
      ..FakeWeb::default()
    });
    assert!(icons.meta("AQUA", fake::ISSUER).await.unwrap().is_none());
    assert!(icons.image("AQUA", fake::ISSUER).await.unwrap().is_none());
  }

  #[tokio::test]
  async fn a_rate_limit_is_an_error_and_is_not_remembered() {
    let icons = icons(FakeWeb {
      horizon_status: 429,
      ..FakeWeb::default()
    });
    for _ in 0..2 {
      assert!(icons.meta("AQUA", fake::ISSUER).await.is_err());
    }
    assert_eq!(icons.web.horizon_hits.load(Ordering::Relaxed), 2);
  }

  #[tokio::test]
  async fn refuses_a_page_in_place_of_an_image() {
    let icons = icons(FakeWeb {
      image_type: "text/html",
      ..FakeWeb::default()
    });
    assert!(icons.image("AQUA", fake::ISSUER).await.unwrap().is_none());
  }

  #[tokio::test]
  async fn a_known_domain_needs_no_horizon() {
    let icons = icons(FakeWeb {
      horizon_status: 500,
      ..FakeWeb::default()
    });
    let meta = icons.meta("USDC", ISSUER).await.unwrap().unwrap();
    assert_eq!(meta.domain, "centre.io");
    assert_eq!(icons.web.horizon_hits.load(Ordering::Relaxed), 0);
  }

  #[tokio::test]
  async fn lists_hits_and_misses_newest_first() {
    let icons = icons(FakeWeb::default());
    icons.image("AQUA", fake::ISSUER).await.unwrap();
    icons.image("NOPE", fake::ISSUER).await.unwrap();
    let listed = icons.cached();
    let short: Vec<_> = listed
      .iter()
      .map(|icon| (icon.code.as_str(), icon.found, icon.bytes))
      .collect();
    assert_eq!(short, [("NOPE", false, 0), ("AQUA", true, 9)]);
    assert_eq!(listed[1].name, "Aquarius");
  }
}
