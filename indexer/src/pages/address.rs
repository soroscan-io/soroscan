//! Reads what the address of a page names, the same way as the app.
//!
//! An id counts only when it was read completely and its checksum fits. What a
//! `Place` holds comes from such ids alone, so all of it can be written into a
//! page, and nothing else of a request ever is.

use reqwest::Url;
use stellar_strkey::{Contract, ed25519};

use super::list::is_project_id;
use crate::history::rows::Position;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Network {
  Mainnet,
  Testnet,
  Futurenet,
}

impl Network {
  fn named(word: &str) -> Option<Self> {
    match word {
      "testnet" => Some(Self::Testnet),
      "futurenet" => Some(Self::Futurenet),
      _ => None,
    }
  }

  /// Where the site shows this network.
  pub fn origin(self) -> &'static str {
    match self {
      Self::Mainnet => "https://soroscan.io",
      Self::Testnet => "https://testnet.soroscan.io",
      Self::Futurenet => "https://futurenet.soroscan.io",
    }
  }
}

/// A token that somebody issued, which is every one but XLM.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Token {
  pub code: String,
  pub issuer: String,
}

/// What one page is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
  Home,
  Contracts,
  PostQuantum,
  /// With the group that is asked for, if it is one of them.
  Projects(Option<&'static str>),
  /// By an id that may not be in the list, or an empty one that cannot be.
  Project(String),
  Account(String),
  Contract(String),
  Xlm,
  Token(Token),
  TokensNamed(String),
  Transaction(String),
  /// One of which only its ledger and its place in there are known.
  TransactionAt(Position),
  Ledger(u32),
  /// Where the app leads whoever typed one of these into the address bar.
  Secret(&'static str),
  /// Something that is not what this page needs.
  Invalid(&'static str),
  Unknown,
}

/// The tabs of the page with all projects.
pub const TABS: [&str; 8] = [
  "all",
  "defi",
  "stablecoins",
  "payments",
  "rwa",
  "apps",
  "infrastructure",
  "more",
];

impl Place {
  /// The path of its page as the site itself writes it. None for what no
  /// search should find.
  pub fn path(&self) -> Option<String> {
    match self {
      Self::Home => Some("/".to_owned()),
      Self::Contracts => Some("/contracts".to_owned()),
      Self::PostQuantum => Some("/contracts/post-quantum".to_owned()),
      Self::Projects(None | Some("all")) => Some("/projects".to_owned()),
      Self::Projects(Some(tab)) => Some(format!("/projects?tab={tab}")),
      Self::Project(id) => Some(format!("/project/{id}")),
      Self::Account(address) => Some(format!("/account/{address}")),
      Self::Contract(address) => Some(format!("/contract/{address}")),
      Self::Xlm => Some("/asset/XLM".to_owned()),
      Self::Token(Token { code, issuer }) => Some(format!("/asset/{code}-{issuer}")),
      Self::TokensNamed(code) => Some(format!("/asset/{code}")),
      Self::Transaction(hash) => Some(format!("/tx/{hash}")),
      Self::TransactionAt(_)
      | Self::Ledger(0)
      | Self::Secret(_)
      | Self::Invalid(_)
      | Self::Unknown => None,
      Self::Ledger(sequence) => Some(format!("/ledger/{sequence}")),
    }
  }
}

/// Where the picture of the page with this path is.
pub fn picture_path(path: &str) -> String {
  format!("/preview{path}.png")
}

/// The path of the page whose picture has this one.
pub fn pictured(path: &str) -> Option<&str> {
  path.strip_prefix("/preview")?.strip_suffix(".png")
}

/// The page that somebody asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asked {
  pub network: Network,
  pub place: Place,
  /// What a link needs before its path to stay on the network.
  pub prefix: &'static str,
}

impl Asked {
  pub fn read(host: &str, path: &str, query: Option<&str>) -> Self {
    let query = query
      .and_then(|query| Url::parse(&format!("https://soroscan.io/?{query}")).ok())
      .map(|url| url.query_pairs().into_owned().collect())
      .unwrap_or_default();
    let of_host = host.split('.').next().and_then(Network::named);
    let of_query = value(&query, "network").and_then(Network::named);

    let parts: Vec<String> = path.split('/').map(decoded).collect();
    let (place, text) = match page_of(&parts, &query) {
      Some(place) => (place, parts.into_iter().rfind(|part| !part.is_empty())),
      None => {
        let text = parts.join("/");
        (find(&text).unwrap_or(Place::Unknown), Some(text))
      }
    };
    let of_text = text.and_then(|text| network_in(&text, &place));
    let network = of_text.or(of_host).or(of_query);
    let network = network.unwrap_or(Network::Mainnet);
    let is_at_home = network == of_host.unwrap_or(Network::Mainnet);
    // such places come from the index, which only the main network has
    let is_placed = matches!(place, Place::TransactionAt(_));
    let place = if is_placed && network != Network::Mainnet {
      Place::Invalid(TX_NEEDS)
    } else {
      place
    };
    Self {
      network,
      place,
      prefix: if is_at_home { "" } else { network.origin() },
    }
  }
}

// the network that a text names beside an id, which can hold such a word too
fn network_in(text: &str, place: &Place) -> Option<Network> {
  let is_id = matches!(place, Place::Project(_)) || place.path()?.ends_with(text);
  let lower = text.to_ascii_lowercase();
  let mut words = lower.split(|letter: char| !is_word(letter));
  let named = words.find_map(Network::named);
  // a link that names no test network is about real money
  let of_link = text.contains("://").then_some(Network::Mainnet);
  named.or(of_link).filter(|_| !is_id)
}

type Query = Vec<(String, String)>;

fn value<'a>(query: &'a Query, name: &str) -> Option<&'a str> {
  let (_, value) = query.iter().find(|(known, _)| known == name)?;
  Some(value)
}

// one that cannot be decoded stays as it is
fn decoded(part: &str) -> String {
  let text = percent_encoding::percent_decode_str(part).decode_utf8();
  text.map_or_else(|_| part.to_owned(), |text| text.into_owned())
}

/// What the address of a transaction has to hold.
const TX_NEEDS: &str = "transaction hash";

// None for a path that is none of the site's own
fn page_of(parts: &[String], query: &Query) -> Option<Place> {
  let [_, parts @ ..] = parts else {
    return None;
  };
  let empty = parts.iter().rev().take_while(|part| part.is_empty());
  let filled = parts.len().saturating_sub(empty.count());
  let (place, id) = match parts.get(..filled)? {
    [] => ("", None),
    [place] => (place.as_str(), None),
    [place, id] => (place.as_str(), Some(id.as_str())),
    _ => return None,
  };
  let place = place.to_ascii_lowercase();
  let expected = |kind| move |id: &str| find(id).unwrap_or(Place::Invalid(kind));
  match (place.as_str(), id) {
    ("", None) => Some(Place::Home),
    ("contracts", None) => Some(Place::Contracts),
    ("contracts", Some(id)) if id.eq_ignore_ascii_case("post-quantum") => Some(Place::PostQuantum),
    ("projects", None) => {
      let asked = value(query, "tab");
      let tab = TABS.into_iter().find(|tab| Some(*tab) == asked);
      Some(Place::Projects(tab))
    }
    ("project", None) => Some(Place::Projects(None)),
    ("project" | "projects", Some(id)) => {
      let id = id.to_ascii_lowercase();
      Some(Place::Project(if is_project_id(&id) {
        id
      } else {
        String::new()
      }))
    }
    ("secret-key", None) => Some(Place::Secret("secret key")),
    ("recovery-phrase", None) => Some(Place::Secret("recovery phrase")),
    ("account", Some(id)) => Some(expected("account address")(id)),
    ("contract", Some(id)) => Some(expected("contract address")(id)),
    ("tx", Some(id)) => Some(placed(id).unwrap_or_else(|| expected(TX_NEEDS)(id))),
    ("ledger", Some(id)) => Some(expected("ledger number")(id)),
    ("asset", Some(id)) => Some(match find(id) {
      Some(Place::Xlm) => Place::Xlm,
      _ if is_code(id) => Place::TokensNamed(id.to_owned()),
      found => found.unwrap_or(Place::Invalid("token")),
    }),
    _ => None,
  }
}

/// So many transactions of one ledger can have a number at Horizon.
const PLACES: u32 = 1 << 20;

// "ledger-place", and only in the one way in which the app writes it
fn placed(text: &str) -> Option<Place> {
  let (ledger, place) = text.split_once('-')?;
  let position = Position {
    ledger: ledger.parse().ok().filter(|ledger| *ledger > 0)?,
    place: place.parse().ok().filter(|place| *place < PLACES)?,
  };
  (position.to_string() == text).then_some(Place::TransactionAt(position))
}

fn is_word(letter: char) -> bool {
  letter.is_ascii_alphanumeric() || letter == '_'
}

/// Whether a token can have this name.
pub fn is_code(text: &str) -> bool {
  (1..=12).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

// what does not show, and comes along when somebody copies an address
fn is_blank(letter: char) -> bool {
  letter.is_whitespace()
    || matches!(letter, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}' | '\u{feff}')
}

// what can stand around an address in a link or in a sentence
fn is_edge(letter: char) -> bool {
  letter.is_whitespace() || "/\\?#&=,;()<>[]{}|\"'`\u{feff}".contains(letter)
}

// what is written before an id to say what it is
const TITLES: [&str; 13] = [
  "address",
  "account",
  "wallet",
  "issuer",
  "contract",
  "from",
  "to",
  "destination",
  "hash",
  "tx",
  "stellar:pubnet",
  "stellar:testnet",
  "stellar",
];

// the rest of a text that begins with one of them, as in "stellar:" or "To = "
fn after_title(text: &str) -> Option<&str> {
  let is_space = |letter: char| letter.is_whitespace() || letter == '\u{feff}';
  TITLES.iter().find_map(|title| {
    let (start, rest) = text.split_at_checked(title.len())?;
    let rest = start.eq_ignore_ascii_case(title).then_some(rest)?;
    let rest = rest.trim_start_matches(is_space).strip_prefix([':', '='])?;
    Some(rest.trim_start_matches(is_space))
  })
}

fn without_titles(text: &str) -> String {
  let mut out = String::new();
  let (mut rest, mut is_in_word) = (text, false);
  while let Some(letter) = rest.chars().next() {
    let after = if is_in_word { None } else { after_title(rest) };
    match after {
      Some(after) => {
        out.push(' ');
        rest = after;
      }
      None => {
        out.push(letter);
        is_in_word = is_word(letter);
        rest = rest.get(letter.len_utf8()..).unwrap_or_default();
      }
    }
  }
  out
}

/// The words of a link or a sentence, without the signs around them.
pub fn words_of(text: &str) -> impl Iterator<Item = &str> {
  text
    .split(is_edge)
    .map(|word| word.trim_matches(|letter| ".:!*_~-".contains(letter)))
    .filter(|word| !word.is_empty())
}

/// What a text names completely, wherever in it the id stands.
fn find(text: &str) -> Option<Place> {
  let text = text.trim_matches(|letter| is_blank(letter) || letter == '/');
  let bare = without_titles(text);
  let whole: String = bare.chars().filter(|letter| !is_blank(*letter)).collect();
  if let Some(found) = read_word(&whole) {
    return Some(found);
  }
  if let Some(digits) = digits_of(text) {
    return ledger(&digits);
  }
  let xlm = ["xlm", "native", "lumen", "lumens"];
  if xlm.iter().any(|name| text.eq_ignore_ascii_case(name)) {
    return Some(Place::Xlm);
  }
  // the id of a pool looks like the hash of a transaction
  let is_pool = |word: &str| {
    let word = word.to_ascii_lowercase();
    word.ends_with("pool") || word.ends_with("pools")
  };
  let mut pairs = words_of(text).zip(words_of(text).skip(1));
  if pairs.any(|(word, next)| is_pool(word) && hash(next).is_some()) {
    return None;
  }
  let named = words_of(&bare).find_map(read_word);
  named.or_else(|| numbered_ledger(text))
}

// a number that a path of another site puts after what it counts
fn numbered_ledger(text: &str) -> Option<Place> {
  let names = ["ledger", "ledgers", "block", "blocks"];
  let is_name = |part: &str| names.iter().any(|name| part.eq_ignore_ascii_case(name));
  let mut parts = text.split('/').skip_while(|part| !is_name(part));
  digits_of(parts.nth(1)?).and_then(|digits| ledger(&digits))
}

fn read_word(word: &str) -> Option<Place> {
  // addresses are written in capitals, which not everything preserves
  let key = word.to_ascii_uppercase();
  if is_account(&key) {
    return Some(Place::Account(key));
  }
  if contract_key(&key).is_some() {
    return Some(Place::Contract(key));
  }
  if let Some(hash) = hash(word) {
    return Some(Place::Transaction(hash));
  }
  read_token(word).map(Place::Token)
}

/// Also takes the number that some sites put behind the issuer, which says how
/// long the code may be.
pub fn read_token(word: &str) -> Option<Token> {
  let (code, rest) = word.split_once(['-', ':'])?;
  let issuer = match rest.split_once('-') {
    None => rest,
    Some((issuer, "1" | "2")) => issuer,
    Some(_) => return None,
  };
  let issuer = issuer.to_ascii_uppercase();
  (is_code(code) && is_issuer(&issuer)).then(|| Token {
    code: code.to_owned(),
    issuer,
  })
}

fn is_issuer(text: &str) -> bool {
  text.len() == 56 && ed25519::PublicKey::from_string(text).is_ok()
}

/// Takes the address of an account and the many M addresses of one.
pub fn is_account(text: &str) -> bool {
  is_issuer(text) || (text.len() == 69 && ed25519::MuxedAccount::from_string(text).is_ok())
}

/// The bytes behind the address of a contract.
pub fn contract_key(text: &str) -> Option<[u8; 32]> {
  let is_long_enough = text.len() == 56; // spares the checksum of all else
  let Contract(key) = is_long_enough.then(|| Contract::from_string(text).ok())??;
  Some(key)
}

/// The account that the ledger knows. An M address is one of many for it.
pub fn base_of(address: &str) -> String {
  ed25519::MuxedAccount::from_string(address).map_or_else(
    |_| address.to_owned(),
    |muxed| format!("{}", ed25519::PublicKey(muxed.ed25519)),
  )
}

fn hash(word: &str) -> Option<String> {
  let digits = word
    .strip_prefix("0x")
    .or_else(|| word.strip_prefix("0X"))
    .unwrap_or(word);
  let is_hash = digits.len() == 64 && digits.bytes().all(|byte| byte.is_ascii_hexdigit());
  is_hash.then(|| digits.to_ascii_lowercase())
}

// a number alone, which people and other sites also write in groups
fn digits_of(text: &str) -> Option<String> {
  let text = text.strip_prefix('#').unwrap_or(text);
  let mut groups = text.split([' ', '.', ',', '_', '\'']);
  let first = groups.next()?;
  let is_number = |group: &str| group.bytes().all(|byte| byte.is_ascii_digit());
  let rest: Vec<&str> = groups.collect();
  let is_grouped = first.len() <= 3 && rest.iter().all(|group| group.len() == 3);
  let is_whole = !first.is_empty() && is_number(first) && rest.iter().all(|group| is_number(group));
  (is_whole && (rest.is_empty() || is_grouped)).then(|| format!("{first}{}", rest.concat()))
}

fn ledger(digits: &str) -> Option<Place> {
  digits.parse().ok().map(Place::Ledger)
}

#[cfg(test)]
mod tests {
  use super::*;
  use proptest::prelude::*;
  use std::time::{Duration, Instant};

  const ACCOUNT: &str = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
  const CONTRACT: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
  const MUXED: &str = "MASTAO2GKFOGO4T5RCJZ5KNUX7FNLYHL6YAQYFZCFU4EGTSZMRXXUAAAAAAAAAAQNANCS";
  const HASH: &str = "a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4c6d8e0a2b4";

  fn read(path: &str) -> Place {
    Asked::read("soroscan.io", path, None).place
  }

  fn account() -> Place {
    Place::Account(ACCOUNT.to_owned())
  }

  fn contract() -> Place {
    Place::Contract(CONTRACT.to_owned())
  }

  fn transaction() -> Place {
    Place::Transaction(HASH.to_owned())
  }

  #[test]
  fn finds_the_id_wherever_it_stands() {
    for (path, wanted) in [
      (format!("/account/{ACCOUNT}"), account()),
      (format!("/account/{}/", ACCOUNT.to_lowercase()), account()),
      (format!("/account/%20{ACCOUNT}%E2%80%8B"), account()),
      (format!("/contract/{ACCOUNT}"), account()),
      (format!("/tx/{CONTRACT}"), contract()),
      (format!("/contracts/{CONTRACT}"), contract()),
      (format!("/{CONTRACT}."), contract()),
      (format!("/tx/0x{}", HASH.to_uppercase()), transaction()),
      (format!("/account/stellar:{ACCOUNT}"), account()),
      (format!("/stellar:pubnet:{ACCOUNT}"), account()),
      (format!("/tx/Hash%20=%20{HASH}"), transaction()),
      (format!("/pool%20hash:%20{HASH}"), transaction()),
      (format!("/send?/to:{CONTRACT}/from:{ACCOUNT}"), contract()),
      (format!("/transactions/{HASH}"), transaction()),
      (format!("/one/two/three/{HASH}/four"), transaction()),
      ("/tx/64000123".to_owned(), Place::Ledger(64_000_123)),
      ("/ledger/64,000,123".to_owned(), Place::Ledger(64_000_123)),
      (
        "/ledger/64%20000%20123".to_owned(),
        Place::Ledger(64_000_123),
      ),
      ("/ledger/0064000123".to_owned(), Place::Ledger(64_000_123)),
      ("/ledger/4294967295".to_owned(), Place::Ledger(u32::MAX)),
      ("/64000123".to_owned(), Place::Ledger(64_000_123)),
      ("/explorer/public/ledger/5".to_owned(), Place::Ledger(5)),
      ("/a/Blocks/64,000,123".to_owned(), Place::Ledger(64_000_123)),
      ("/asset/Lumens".to_owned(), Place::Xlm),
      ("/native".to_owned(), Place::Xlm),
      (
        "/asset/12345".to_owned(),
        Place::TokensNamed("12345".to_owned()),
      ),
      ("/contracts//".to_owned(), Place::Contracts),
      ("/Contracts/Post-Quantum/".to_owned(), Place::PostQuantum),
      ("/PROJECTS".to_owned(), Place::Projects(None)),
      (
        format!("/account/{MUXED}"),
        Place::Account(MUXED.to_owned()),
      ),
    ] {
      assert_eq!(read(&path), wanted, "{path}");
    }
  }

  #[test]
  fn what_names_nothing_is_not_kept() {
    let typo = format!("{}Q", ACCOUNT.get(..55).unwrap());
    let secret = "SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X";
    let long = "x".repeat(100_000);
    let digits = "9".repeat(100_000);
    for (path, wanted) in [
      (format!("/account/{typo}"), "account address"),
      (format!("/account/{secret}"), "account address"),
      (format!("/account/{long}"), "account address"),
      ("/account/%zz%ff%00".to_owned(), "account address"),
      (
        "/account/%E2%80%AEabc%3Cscript%3E".to_owned(),
        "account address",
      ),
      (
        "/contract/<script>alert(1)<\\script>".to_owned(),
        "contract address",
      ),
      ("/tx/zzzz".to_owned(), "transaction hash"),
      ("/ledger/4294967296".to_owned(), "ledger number"),
      ("/ledger/64,00,123".to_owned(), "ledger number"),
      ("/ledger/,".to_owned(), "ledger number"),
      ("/ledger/+5".to_owned(), "ledger number"),
      (format!("/ledger/{digits}"), "ledger number"),
      ("/asset/not-an-asset".to_owned(), "token"),
      ("/asset/THIRTEENCHARS".to_owned(), "token"),
    ] {
      let place = read(&path);
      assert_eq!(place, Place::Invalid(wanted), "{path}");
      assert_eq!(place.path(), None);
    }
    for path in [
      "/about".to_owned(),
      "/account".to_owned(),
      format!("/{secret}"),
      format!("/pool/{HASH}"),
      format!("/explorer/public/liquidity-pools/{HASH}"),
      format!("/{}", "a/".repeat(50_000)),
    ] {
      assert_eq!(read(&path), Place::Unknown, "{path}");
    }
    for path in ["/project/Not%20an%20id", "/project/a--b", "/project/%2F"] {
      assert_eq!(read(path), Place::Project(String::new()), "{path}");
    }
  }

  #[test]
  fn a_place_in_a_ledger_is_read_as_the_app_writes_it() {
    for (text, ledger, place) in [
      ("38115806-122", 38_115_806, 122),
      ("3-0", 3, 0),
      ("4294967295-1048575", u32::MAX, 1_048_575),
    ] {
      let wanted = Place::TransactionAt(Position { ledger, place });
      assert_eq!(wanted.path(), None);
      for path in [format!("/tx/{text}"), format!("/TX/{text}/")] {
        assert_eq!(read(&path), wanted, "{path}");
      }
    }
    for text in [
      "38115806-",
      "-122",
      "0-1",
      "038115806-122",
      "38115806-0122",
      "+38115806-122",
      "38115806-+122",
      "38115806-122-1",
      "%2038115806-122",
      "38115806-122%0A",
      "4294967296-0",
      "38115806-1048576",
    ] {
      let path = format!("/tx/{text}");
      assert_eq!(read(&path), Place::Invalid("transaction hash"), "{path}");
    }
    let of_testnet = Asked::read("testnet.soroscan.io", "/tx/38115806-122", None);
    assert_eq!(of_testnet.place, Place::Invalid("transaction hash"));
    assert_eq!(read("/38115806-122"), Place::Unknown);
  }

  #[test]
  fn a_long_text_is_read_in_no_time() {
    let start = Instant::now();
    for part in [" ", "\u{feff}", "to ", "to:", "to", "/", "-", "a "] {
      let path = format!("/account/to{}x", part.repeat(20_000));
      assert_eq!(read(&path).path(), None, "{part}");
    }
    let time = start.elapsed();
    assert!(time < Duration::from_secs(2), "{time:?}");
  }

  #[test]
  fn knows_which_network_is_meant() {
    let path = format!("/explorer/testnet/contract/{CONTRACT}");
    let caip = format!("/account/stellar:testnet:{ACCOUNT}");
    let token = format!("/asset/testnet-{ACCOUNT}");
    let link = format!("/account/https:%2F%2Fexample.org%2F{ACCOUNT}");
    for (host, path, query, wanted) in [
      ("soroscan.io", "/", None, Network::Mainnet),
      (
        "www.soroscan.io:443",
        "/",
        Some("network=mainnet"),
        Network::Mainnet,
      ),
      (
        "testnet.soroscan.io",
        "/",
        Some("network=futurenet"),
        Network::Testnet,
      ),
      ("futurenet.soroscan.io", "/", None, Network::Futurenet),
      (
        "soroscan.io",
        "/",
        Some("a=1&network=testnet"),
        Network::Testnet,
      ),
      (
        "soroscan.io",
        "/",
        Some("network=Testnet"),
        Network::Mainnet,
      ),
      (
        "",
        "/",
        Some("network=%zz&&&=&network=testnet"),
        Network::Mainnet,
      ),
      ("soroscan.io", path.as_str(), None, Network::Testnet),
      ("soroscan.io", caip.as_str(), None, Network::Testnet),
      ("soroscan.io", token.as_str(), None, Network::Mainnet),
      ("testnet.soroscan.io", link.as_str(), None, Network::Mainnet),
      ("soroscan.io", "/project/My-Testnet", None, Network::Mainnet),
      (
        "testnet.soroscan.io",
        "/account/https://",
        None,
        Network::Testnet,
      ),
    ] {
      let asked = Asked::read(host, path, query);
      assert_eq!(asked.network, wanted, "{host} {path} {query:?}");
    }
  }

  proptest! {
    // whatever is asked for, what is sent is made of these letters
    #[test]
    fn the_path_of_a_page_is_harmless(
      parts in prop::collection::vec(prop_oneof![
        prop::sample::select(vec![
          "account", "contract", "asset", "tx", "ledger", "project", "projects", "pool",
          "contracts", "post-quantum",
          "testnet", "/", "/", "/", "-", ":", "%20", "%3C", "%E2%80%AE", "5", ACCOUNT, CONTRACT, MUXED, HASH,
        ]).prop_map(str::to_owned),
        any::<char>().prop_map(String::from),
      ], 0..8),
      query in "[a-z=&%+]{0,20}",
      host in ".{0,20}",
    ) {
      let asked = Asked::read(&host, &format!("/{}", parts.concat()), Some(&query));
      let path = asked.place.path().unwrap_or_default();
      prop_assert!(path.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"/?=-".contains(&byte)));
      prop_assert!(path.len() < 100);
    }
  }
}
