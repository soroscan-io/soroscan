//! What the picture of a page says.
//!
//! It begins like the page: the name, what it is and whose, and what it goes by
//! exactly. Then come two numbers or one sentence: what can still be read when a
//! chat shows it 300 pixels wide. A warning takes the place of the numbers. What
//! is not known is left out here too.

use std::hash::{DefaultHasher, Hash, Hasher};

use reqwest::Url;

use super::address::{Network, Place, Token};
use super::face::{Face, Rgb};
use super::facts::Page;
use super::horizon::Fact;
use super::list::{Award, Mark, Project, ReportedWebsite};
use super::texts::{REPLACED, warning_word};
use super::words::{count, grouped, large, moment, month, short};

const GOLD: Rgb = [0xf5, 0xc8, 0x4c];
const GREEN: Rgb = [0x34, 0xd3, 0x99];
const RED: Rgb = [0xff, 0x7b, 0x7e];

const CHECK: [&[u8; 7]; 7] = [
  b".......", b"......#", b".....##", b"#...##.", b"##.##..", b".###...", b"..#....",
];
const CROSS: [&[u8; 7]; 7] = [
  b"##...##", b"###.###", b".#####.", b"..###..", b".#####.", b"###.###", b"##...##",
];
const ENTRIES: [&[u8; 7]; 7] = [
  b"##.####", b".......", b"##.###.", b".......", b"##.####", b".......", b"##.##..",
];

/// Whose something is, with the logo of a project.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Owner {
  pub name: String,
  pub logo: Option<Url>,
}

/// What something goes by exactly, as short as it can be compared.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Identifier {
  /// What to say before it, if it is that of something else.
  pub before: &'static str,
  pub short: String,
  /// Leads somewhere on the page, so it has the color of a link.
  pub is_link: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Card {
  pub face: Face,
  /// Stands in the place of the face when it can be had.
  pub logo: Option<Url>,
  /// Whether the logo is that of a token, which are round everywhere.
  pub is_round: bool,
  /// Once more a face, large and faint. That of an address wherever there is
  /// one, because a logo would look like a box there.
  pub behind: Face,
  /// To be seen before all else.
  pub warning: Option<&'static str>,
  pub name: String,
  /// What it is, in a few words, or nothing.
  pub kind: String,
  pub owner: Option<Owner>,
  pub identifier: Option<Identifier>,
  pub says: Option<String>,
  /// At most two, each with what it counts.
  pub numbers: Vec<(String, String)>,
}

impl Card {
  fn new(face: Face, name: String, kind: String) -> Self {
    Self {
      behind: face.clone(),
      face,
      logo: None,
      is_round: false,
      warning: None,
      name,
      kind,
      owner: None,
      identifier: None,
      says: None,
      numbers: Vec::new(),
    }
  }

  // what somebody warns about takes the place of all else there is to say
  fn warn(&mut self, mark: Mark<'_>, website: Option<ReportedWebsite<'_>>) -> bool {
    let of_address = warning_word(mark).map(|word| {
      let reason = mark.report.unwrap_or("Its own project warns about it.");
      (word, reason.to_owned())
    });
    let of_website = website.map(|ReportedWebsite { domain, note }| {
      let reason = format!("{domain}: {note}");
      ("Reported website", reason)
    });
    (self.warning, self.says) = of_address.or(of_website).unzip();
    self.warning.is_some()
  }

  /// Another one whenever the picture says something else. As part of its
  /// address it keeps others from showing an old picture.
  pub fn version(&self) -> String {
    let mut hasher = DefaultHasher::new();
    self.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
  }
}

// a number and what it counts, out of "1 call"
fn number(counted: &str) -> (String, String) {
  let (number, noun) = counted.split_once(' ').unwrap_or((counted, ""));
  (number.to_owned(), with_capital(noun))
}

fn in_a_week(calls: u64) -> (String, String) {
  let (number, noun) = number(&count(calls, "call"));
  (number, format!("{noun} in 7 days"))
}

fn with_capital(text: &str) -> String {
  let mut letters = text.chars();
  let first = letters.next().map(|first| first.to_ascii_uppercase());
  first.into_iter().chain(letters).collect()
}

fn kind_of(project: &Project) -> String {
  match project.kind.as_str() {
    "defi" => "DeFi".to_owned(),
    "rwa" => "Real-world assets".to_owned(),
    kind => with_capital(kind),
  }
}

impl Page<'_> {
  /// None where nothing is, and for a page that is not about one thing.
  pub fn card(&self) -> Option<Card> {
    match &self.asked.place {
      Place::Account(address) => self.address_card(address, "account"),
      Place::Contract(address) => self.address_card(address, "contract"),
      Place::Xlm => {
        let kind = "The coin of the Stellar network".to_owned();
        let mut card = Card::new(Face::Xlm, "XLM".to_owned(), kind);
        card.says = Some("Its price, its supply, and what it is for".to_owned());
        Some(card)
      }
      Place::Token(token) => self.token_card(token),
      Place::Project(id) => self.project_card(self.list.project(id)?),
      Place::Transaction(hash) => self.transaction_card(hash),
      Place::Ledger(sequence) => self.ledger_card(*sequence),
      Place::Home
      | Place::Contracts
      | Place::PostQuantum
      | Place::Projects(_)
      | Place::TokensNamed(_)
      | Place::TransactionAt(_)
      | Place::Secret(_)
      | Place::Invalid(_)
      | Place::Unknown => None,
    }
  }

  fn website(&self) -> Option<ReportedWebsite<'_>> {
    self.reported_website().map(|(_, website)| website)
  }

  // the project, or only a name when that is all there is to know
  fn owner(&self, address: &str, is_title: bool) -> Option<Owner> {
    let name = self.list.mark(address).name?;
    let project = self.list.project_of(name).map(|project| Owner {
      name: project.name.clone(),
      logo: project.logo.clone(),
    });
    project.or_else(|| {
      let name = name.name.clone();
      (!is_title).then_some(Owner { name, logo: None })
    })
  }

  fn address_card(&self, address: &str, thing: &str) -> Option<Card> {
    let mark = self.list.mark(address);
    let kind = match mark.name {
      Some(name) => {
        let is_told = name.is_old && warning_word(mark).is_none();
        let replaced = if is_told { REPLACED } else { "" };
        format!("{} {thing}{replaced}", with_capital(&name.kind))
      }
      None => match self.asked.network {
        // the report says what is known about it
        Network::Mainnet if mark.report.is_some() => String::new(),
        Network::Mainnet => "Name not known".to_owned(),
        Network::Testnet => "On testnet".to_owned(),
        Network::Futurenet => "On futurenet".to_owned(),
      },
    };
    let title = mark
      .name
      .map_or_else(|| with_capital(thing), |name| name.name.clone());
    let mut card = Card::new(Face::of_address(address)?, title, kind);
    card.owner = self.owner(address, true);
    card.identifier = Some(Identifier {
      before: "",
      short: short(address, 6),
      is_link: true,
    });
    if card.warn(mark, self.website()) {
      return Some(card);
    }
    if let Some(Fact::Account { xlm, tokens, .. }) = self.known.fact {
      card.numbers.push((large(*xlm), "XLM".to_owned()));
      if *tokens > 0 {
        card.numbers.push(number(&count(*tokens, "other token")));
      }
    } else if let Some(used) = self.use_of(address) {
      let calls = used.is_counted().then(|| in_a_week(used.calls));
      card.numbers.extend(calls);
      let first = used
        .since
        .map(|since| (month(since), "First call".to_owned()));
      card.numbers.extend(first);
    }
    Some(card)
  }

  fn token_card(&self, token: &Token) -> Option<Card> {
    if self.known.fact == Some(&Fact::Missing) {
      return None;
    }
    let face = Face::of_token(&token.code);
    let mut card = Card::new(face, token.code.clone(), String::new());
    card.is_round = true;
    card.owner = self.owner(&token.issuer, false);
    card.identifier = Some(Identifier {
      before: "Issued by",
      short: short(&token.issuer, 6),
      is_link: true,
    });
    card.behind = Face::of_address(&token.issuer)?;
    if card.warn(self.list.mark(&token.issuer), self.website()) {
      return Some(card);
    }
    let mut projects = self.list.projects.iter();
    let own = projects.find(|project| project.tokens.contains(token));
    card.logo = own.and_then(|project| project.logo_of(token)).cloned();
    if let Some(Fact::Token {
      holders, supply, ..
    }) = self.known.fact
    {
      card.numbers.push(number(&count(*holders, "holder")));
      card.numbers.push((large(*supply), "Supply".to_owned()));
    }
    Some(card)
  }

  fn project_card(&self, project: &Project) -> Option<Card> {
    let behind = match project.addresses.first() {
      Some(address) => Face::of_address(address)?,
      None => Face::of_token(&project.name),
    };
    let token = project.tokens.first();
    let face = token.map(|token| Face::of_token(&token.code));
    let face = face.unwrap_or_else(|| behind.clone());
    let mut card = Card::new(face, project.name.clone(), kind_of(project));
    card.behind = behind;
    card.logo.clone_from(&project.logo);
    let calls = self.total(project).map(|used| used.calls);
    let calls = calls.filter(|calls| *calls > 0).map(in_a_week);
    let contracts = project.contracts().count();
    let known = [
      (contracts, "known contract"),
      (project.tokens.len(), "known token"),
    ];
    let known = known.into_iter().filter(|(many, _)| *many > 0);
    let known = known.map(|(many, noun)| number(&count(many, noun)));
    card.numbers = calls.into_iter().chain(known).take(2).collect();
    let awards: Vec<&Award> = project.community_awards().collect();
    if !project.addresses.is_empty() && card.numbers.is_empty() {
      let accounts = count(project.addresses.len(), "known account");
      card.numbers.push(number(&accounts));
    }
    // there is always one where no address is known
    if let ([], Some(award)) = (card.numbers.as_slice(), awards.first()) {
      card.numbers.push(match awards.len() {
        1 => (award.round.clone(), "Community Fund round".to_owned()),
        many => (many.to_string(), "Community Fund awards".to_owned()),
      });
    }
    Some(card)
  }

  fn transaction_card(&self, hash: &str) -> Option<Card> {
    let Some(Fact::Transaction {
      did,
      succeeded,
      closed_at,
      ..
    }) = self.known.fact
    else {
      return None;
    };
    let (face, name) = if *succeeded {
      (Face::drawn(GREEN, CHECK), "Transaction succeeded")
    } else {
      (Face::drawn(RED, CROSS), "Transaction failed")
    };
    let mut card = Card::new(face, name.to_owned(), moment(*closed_at));
    card.identifier = Some(Identifier {
      before: "",
      short: short(hash, 6),
      is_link: false,
    });
    if card.warn(Mark::default(), self.website()) {
      return Some(card);
    }
    let parts = self.parts(did);
    let parts: Vec<&str> = parts.iter().map(|(text, _)| text.as_str()).collect();
    card.says = Some(parts.join(" "));
    Some(card)
  }

  fn ledger_card(&self, sequence: u32) -> Option<Card> {
    let Some(Fact::Ledger {
      succeeded,
      failed,
      operations,
      closed_at,
    }) = self.known.fact
    else {
      return None;
    };
    let face = Face::drawn(GOLD, ENTRIES);
    let name = format!("Ledger {}", grouped(sequence));
    let mut card = Card::new(face, name, moment(*closed_at));
    let transactions = succeeded.saturating_add(*failed);
    card
      .numbers
      .push(number(&count(transactions, "transaction")));
    card.numbers.push(number(&count(*operations, "operation")));
    Some(card)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::examples::{
    EXCHANGE, HASH, NOBODY, OLD_DESK, OLD_POOL, ROUTER, SCAM, UNKNOWN, UNSAFE, asked, at, cases,
    list, numbers, used,
  };
  use crate::pages::facts::Known;
  use crate::pages::index::{Numbers, Use};
  use crate::pages::list::List;
  use crate::pages::operation::Piece;
  use serde_json::json;

  const FUND: &str = "/asset/FUND-GBFFKYDLO2AYZF5CVW4MHTWZ4TX7UBIQDMTDCPCHKJOWQ436RGKJ7CTF";

  fn card(path: &str, used: Option<&Use>, fact: Option<&Fact>) -> Option<Card> {
    let (list, numbers) = (list(), numbers());
    let known = Known {
      list: &list,
      numbers: &numbers,
      used,
      fact,
    };
    Page::new(&asked(path, &list), &known).card()
  }

  // all that can be read on it, from the top to the bottom
  fn read(card: Option<Card>) -> String {
    let card = card.unwrap();
    let mut lines = vec![
      card.warning.unwrap_or_default().to_owned(),
      card.name,
      card.kind,
      card.owner.map(|owner| owner.name).unwrap_or_default(),
    ];
    let identifier = card.identifier;
    lines.extend(identifier.map(|Identifier { before, short, .. }| {
      let words = format!("{before} {short}");
      words.trim().to_owned()
    }));
    lines.extend(card.says);
    lines.extend(
      card
        .numbers
        .iter()
        .map(|(number, of)| format!("{number} {of}")),
    );
    lines.retain(|line| !line.is_empty());
    lines.join(" | ")
  }

  #[test]
  fn each_page_says_the_most_important_things() {
    let account = Fact::Account {
      xlm: 28_290_000_000,
      tokens: 1,
      website: Some("good.example".to_owned()),
    };
    let token = Fact::Token {
      holders: 2_652_301,
      supply: 4_483_000_000_000_000,
      website: Some("good.example".to_owned()),
    };
    let ledger = Fact::Ledger {
      succeeded: 188,
      failed: 50,
      operations: 1,
      closed_at: at("2026-12-27T18:34:00Z"),
    };
    let called = used(7, "swap", Some("2024-11-02T10:00:00Z"));
    for (path, used, fact, says) in [
      (
        format!("/account/{EXCHANGE}"),
        None,
        Some(&account),
        "Example Exchange | Exchange account | GASTAO...XXUDB4 | 2,829 XLM | 1 Other token",
      ),
      (
        format!("/account/{NOBODY}"),
        None,
        None,
        "Account | Name not known | GADQOB...DQOZPI",
      ),
      (
        format!("/contract/{ROUTER}"),
        None,
        None,
        "Swap router | Router contract | Swap | CCM2JL...R65MAC | 1,234,567 Calls in 7 days | Mar 2024 First call",
      ),
      (
        format!("/contract/{OLD_POOL}"),
        None,
        None,
        "Swap old pool | Pool contract, replaced by a newer one | Swap | CC7MTV...EBGE7B | 3 Calls in 7 days | Feb 2024 First call",
      ),
      (
        format!("/contract/{UNKNOWN}"),
        Some(&called),
        None,
        "Contract | Name not known | CBJF22...OKP3RO | 7 Calls in 7 days | Nov 2024 First call",
      ),
      (
        FUND.to_owned(),
        None,
        Some(&token),
        "FUND | Big Bank | Issued by GBFFKY...KJ7CTF | 2,652,301 Holders | 448.3 million Supply",
      ),
      (
        "/asset/XLM".to_owned(),
        None,
        None,
        "XLM | The coin of the Stellar network | Its price, its supply, and what it is for",
      ),
      (
        "/project/swap".to_owned(),
        None,
        None,
        "Swap | DeFi | 1,234,571 Calls in 7 days | 3 Known contracts",
      ),
      (
        "/project/new-library".to_owned(),
        None,
        None,
        "New library | Tool | #44 Community Fund round",
      ),
      (
        "/ledger/66221000".to_owned(),
        None,
        Some(&ledger),
        "Ledger 66,221,000 | Dec 27, 2026, 18:34 UTC | 238 Transactions | 1 Operation",
      ),
    ] {
      assert_eq!(read(card(&path, used, fact)), says);
    }
  }

  #[test]
  fn a_transaction_says_what_it_did() {
    let fact = |succeeded| Fact::Transaction {
      did: vec![
        Piece::Address(SCAM.to_owned()),
        Piece::Text("sent".to_owned()),
        Piece::Text("5".to_owned()),
        Piece::Token {
          code: "XLM".to_owned(),
          issuer: None,
          is_named: false,
        },
      ],
      succeeded,
      ledger: 60_123_456,
      closed_at: at("2026-12-28T02:45:10Z"),
      memo: Some("Thanks from good.example".to_owned()),
    };
    let path = format!("/tx/{HASH}");
    for (succeeded, name) in [
      (true, "Transaction succeeded"),
      (false, "Transaction failed"),
    ] {
      let says = "Reported address GABQ...ROAT sent 5 XLM";
      let wanted = format!("{name} | Dec 28, 2026, 02:45 UTC | a2b4c6...e0a2b4 | {says}");
      assert_eq!(read(card(&path, None, Some(&fact(succeeded)))), wanted);
    }
  }

  #[test]
  fn a_warning_takes_the_place_of_numbers() {
    let website = Some("www.bad.example".to_owned());
    let account = Fact::Account {
      xlm: 1,
      tokens: 1,
      website: website.clone(),
    };
    let token = Fact::Token {
      holders: 9,
      supply: 9,
      website: website.clone(),
    };
    let transaction = Fact::Transaction {
      did: vec![Piece::Text("paid".to_owned())],
      succeeded: true,
      ledger: 60_123_456,
      closed_at: at("2026-12-28T02:45:10Z"),
      memo: website,
    };
    let note = "Took money for a room that does not exist.";
    let reason = "bad.example: Asks for the recovery phrase of its visitors.";
    for (path, fact, says) in [
      (
        format!("/account/{SCAM}"),
        Some(&account),
        format!("Reported | Account | GABQ4G...GVROAT | {note}"),
      ),
      (
        format!("/asset/FREE-{SCAM}"),
        Some(&token),
        format!("Reported | FREE | Issued by GABQ4G...GVROAT | {note}"),
      ),
      (
        format!("/asset/FREE-{OLD_DESK}"),
        Some(&token),
        "Do not use | FREE | Old desk | Issued by GAIUM6...DXYQ6D | Its own project warns about it.".to_owned(),
      ),
      (
        format!("/contract/{UNSAFE}"),
        None,
        "Do not use | Swap old controller | Protocol contract | Swap | CDR656...WTQD4A | Its own project warns about it."
          .to_owned(),
      ),
      // that there is a newer one is less than that
      (
        format!("/account/{OLD_DESK}"),
        None,
        "Do not use | Old desk | Service account | GAIUM6...DXYQ6D | Its own project warns about it.".to_owned(),
      ),
      (
        format!("/account/{EXCHANGE}"),
        Some(&account),
        format!("Reported website | Example Exchange | Exchange account | GASTAO...XXUDB4 | {reason}"),
      ),
      (
        FUND.to_owned(),
        Some(&token),
        format!("Reported website | FUND | Big Bank | Issued by GBFFKY...KJ7CTF | {reason}"),
      ),
      (
        format!("/tx/{HASH}"),
        Some(&transaction),
        format!("Reported website | Transaction succeeded | Dec 28, 2026, 02:45 UTC | a2b4c6...e0a2b4 | {reason}"),
      ),
    ] {
      assert_eq!(read(card(&path, None, fact)), says);
    }
  }

  #[test]
  fn what_is_not_known_is_left_out() {
    let path = format!("/contract/{UNKNOWN}");
    for (used, says) in [
      (None, ""),
      (Some(used(0, "", None)), ""),
      (
        Some(used(0, "", Some("2024-03-05T10:00:00Z"))),
        " | 0 Calls in 7 days | Mar 2024 First call",
      ),
      // it came after the count, so nobody knows how many there were
      (
        Some(used(0, "", Some("2026-12-28T01:00:00Z"))),
        " | Dec 2026 First call",
      ),
      (Some(used(1, "", None)), " | 1 Call in 7 days"),
    ] {
      let wanted = format!("Contract | Name not known | CBJF22...OKP3RO{says}");
      assert_eq!(read(card(&path, used.as_ref(), None)), wanted);
    }
    assert_eq!(
      read(card(FUND, None, None)),
      "FUND | Big Bank | Issued by GBFFKY...KJ7CTF"
    );
    for (path, fact) in [
      (format!("/tx/{HASH}"), None),
      (format!("/tx/{HASH}"), Some(&Fact::Missing)),
      (format!("/tx/{HASH}"), Some(&Fact::TooOld)),
      ("/ledger/66221000".to_owned(), None),
      (FUND.to_owned(), Some(&Fact::Missing)),
    ] {
      assert_eq!(card(&path, None, fact), None, "{path}");
    }
  }

  #[test]
  fn a_logo_is_that_of_a_project_that_nobody_warns_about() {
    let mut body = cases()["list"].clone();
    let logo = |name: &str| format!("https://list.example/logos/{name}.png");
    body["projects"][0]["logo"] = json!(logo("bank"));
    body["projects"][1]["logo"] = json!(logo("swap"));
    let own = "SWAP-GBXXVBMQTOTLDPGH2LO6R476BEKB6KRVIBFVMYLMO6BI3GFDV244JWOC";
    body["projects"][1]["token_logos"] = json!({ own: logo("own") });
    let base = Url::parse("https://list.example").unwrap();
    let list = List::read(body.to_string().as_bytes(), &base).unwrap();
    let bad = Fact::Token {
      holders: 1,
      supply: 1,
      website: Some("bad.example".to_owned()),
    };
    for (path, fact, name) in [
      ("/project/swap", None, Some("swap")),
      (FUND, None, Some("bank")),
      (FUND, Some(&bad), None),
      (&format!("/asset/{own}"), None, Some("own")),
      // anybody can take the name of a token
      (&format!("/asset/SWAP-{NOBODY}"), None, None),
      (&format!("/asset/SWAP-{SCAM}"), None, None),
      (&format!("/contract/{ROUTER}"), None, None),
    ] {
      let known = Known {
        list: &list,
        numbers: &Numbers::default(),
        used: None,
        fact,
      };
      let card = Page::new(&asked(path, &list), &known).card().unwrap();
      let wanted = name.map(logo);
      assert_eq!(card.logo.as_ref().map(Url::as_str), wanted.as_deref());
      assert_eq!(card.is_round, path.starts_with("/asset/"), "{path}");
    }
  }

  #[test]
  fn another_network_has_no_names() {
    let nothing = List::default();
    let known = Known {
      list: &nothing,
      numbers: &Numbers::default(),
      used: None,
      fact: None,
    };
    let path = format!("https://testnet.soroscan.io/account/{EXCHANGE}");
    let card = Page::new(&asked(&path, &nothing), &known).card();
    assert_eq!(read(card), "Account | On testnet | GASTAO...XXUDB4");
  }

  #[test]
  fn a_picture_gets_another_address_when_it_says_something_else() {
    let version = |xlm| {
      let fact = Fact::Account {
        xlm,
        tokens: 0,
        website: None,
      };
      let card = card(&format!("/account/{NOBODY}"), None, Some(&fact));
      card.unwrap().version()
    };
    assert_eq!(version(10_000_000), version(10_000_000));
    assert_ne!(version(10_000_000), version(20_000_000));
  }

  #[test]
  fn drawings_and_words_are_those_of_the_app() {
    let cases = cases();
    for (name, rows) in [("succeeded", CHECK), ("failed", CROSS), ("ledger", ENTRIES)] {
      let rows = rows.map(|row| std::str::from_utf8(row).unwrap());
      assert_eq!(cases["drawings"][name], json!(rows), "{name}");
    }
    let mut project = list().project("swap").unwrap().clone();
    for case in cases["projectKinds"].as_array().unwrap() {
      project.kind = case["kind"].as_str().unwrap().to_owned();
      assert_eq!(case["says"], kind_of(&project));
    }
  }
}
