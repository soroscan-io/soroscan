//! The public list of names, projects and reports.
//!
//! An entry that is not what it should be leaves out itself and nothing else.
//! An answer without a single name is no list. Every text is cleaned and cut
//! here, on its way in, so no reader of a `List` has to think of it.

use std::collections::{BTreeMap, HashMap};

use reqwest::{Client, StatusCode, Url};
use serde_json::{Map, Value};

use super::address::{Token, base_of, contract_key, is_account, read_token, words_of};
use super::words::plain;
use crate::error::{Error, Result};
use crate::remote::read_limited;

// many times as much as the list has today
const MAX_BYTES: usize = 8 << 20;

const LONGEST_NAME: usize = 60;
const LONGEST_KIND: usize = 30;
const LONGEST_ROUND: usize = 12;
const LONGEST_ABOUT: usize = 400;
const LONGEST_NOTE: usize = 200;
const LONGEST_ID: usize = 40;

const ROLES: [&str; 13] = [
  "bridge",
  "factory",
  "governance",
  "issuer",
  "market",
  "oracle",
  "pool",
  "router",
  "staking",
  "strategy",
  "token",
  "treasury",
  "vault",
];
// they say that somebody runs it, but not what it is
const VAGUE_KINDS: [&str; 2] = ["protocol", "service"];

/// Whose an address is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Name {
  pub name: String,
  /// What the address is for, in small letters, such as "exchange".
  pub kind: String,
  /// The id of a project of the same list.
  pub project: Option<String>,
  /// The project itself warns about it.
  pub is_unsafe: bool,
  pub is_old: bool,
  pub needs_memo: bool,
}

/// Money that a program for builders gave a project.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Award {
  /// Such as "scf-build".
  pub program: String,
  /// A number such as "#44", or a time such as "Q4 2026".
  pub round: String,
  /// The page of the program that says so.
  pub source: Url,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Project {
  pub id: String,
  pub name: String,
  pub kind: String,
  pub about: String,
  pub website: Option<Url>,
  /// From the place of the list itself.
  pub logo: Option<Url>,
  pub tokens: Vec<Token>,
  /// Only of those that look different from the project.
  token_logos: Vec<(Token, Url)>,
  /// In the order of the list, none as long as nobody could prove one.
  pub addresses: Vec<String>,
  pub funding: Vec<Award>,
  /// Nobody can use it anymore, as far as its website tells.
  pub is_gone: bool,
}

impl Project {
  pub fn logo_of(&self, token: &Token) -> Option<&Url> {
    let own = self.token_logos.iter().find(|(of, _)| of == token);
    own.map(|(_, logo)| logo).or(self.logo.as_ref())
  }

  pub fn contracts(&self) -> impl Iterator<Item = &String> {
    self
      .addresses
      .iter()
      .filter(|address| address.starts_with('C'))
  }

  /// What it got from the Stellar Community Fund.
  pub fn community_awards(&self) -> impl Iterator<Item = &Award> {
    let is_of_the_fund = |award: &&Award| award.program.starts_with("scf-");
    self.funding.iter().filter(is_of_the_fund)
  }

  /// Those that do more than issue the tokens it names anyway.
  pub fn accounts<'a>(&'a self, list: &'a List) -> impl Iterator<Item = &'a String> {
    self.addresses.iter().filter(|address| {
      let is_issuer = self.tokens.iter().any(|token| token.issuer == **address)
        && list
          .names
          .get(*address)
          .is_some_and(|name| name.kind == "issuer");
      !address.starts_with('C') && !is_issuer
    })
  }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct List {
  pub names: BTreeMap<String, Name>,
  /// What happened there, by the address.
  pub reports: BTreeMap<String, String>,
  /// The same for websites, by a name such as example.com.
  pub websites: BTreeMap<String, String>,
  pub projects: Vec<Project>,
}

/// What the list says about one address.
#[derive(Debug, Clone, Copy, Default)]
pub struct Mark<'a> {
  pub name: Option<&'a Name>,
  pub report: Option<&'a str>,
}

/// A report about a website, which goes for everything below it too.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReportedWebsite<'a> {
  /// Its name on the list.
  pub domain: &'a str,
  pub note: &'a str,
}

impl List {
  pub async fn fetch(client: &Client, base: &Url) -> Result<Self> {
    let failed = |reason: String| Error::Usage(format!("list of names: {reason}"));
    let url = format!("{}/labels.json", base.as_str().trim_end_matches('/'));
    let response = client.get(url).send().await?;
    if response.status() != StatusCode::OK {
      return Err(failed(format!("answered {}", response.status())));
    }
    let body = read_limited(response, MAX_BYTES).await?;
    let body = body.ok_or_else(|| failed("too large".to_owned()))?;
    Self::read(&body, base).ok_or_else(|| failed("has no names".to_owned()))
  }

  pub fn read(body: &[u8], base: &Url) -> Option<Self> {
    let body: Value = serde_json::from_slice(body).ok()?;
    let named = entries_by("address", body.get("names")?, &["name", "kind"])?;
    let reports = entries_by("address", body.get("reports")?, &["note"])?;
    let websites = body.get("domains");
    let websites = websites.and_then(|entries| entries_by("domain", entries, &["note"]));
    let mut owned: HashMap<&str, Vec<String>> = HashMap::new();
    for (address, entry) in &named {
      if let Some(project) = text(entry, "project")
        && (contract_key(address).is_some() || is_account(address))
      {
        owned.entry(project).or_default().push(address.clone());
      }
    }
    let entries = body.get("projects").and_then(Value::as_array);
    let projects: Vec<Project> = entries
      .into_iter()
      .flatten()
      .filter_map(|entry| read_project(entry, &mut owned, base))
      .collect();
    let names: BTreeMap<String, Name> = named
      .into_iter()
      .filter_map(|(address, entry)| Some((address, read_name(entry, &projects)?)))
      .collect();
    (!names.is_empty()).then_some(Self {
      names,
      reports: notes_of(reports),
      websites: notes_of(websites.unwrap_or_default()),
      projects,
    })
  }

  pub fn mark(&self, address: &str) -> Mark<'_> {
    let account = base_of(address);
    Mark {
      name: self.names.get(&account),
      report: self.reports.get(&account).map(String::as_str),
    }
  }

  /// The report about a website, however its name is written. One about
  /// example.com also covers pay.example.com, but never notexample.com.
  pub fn website(&self, website: &str) -> Option<ReportedWebsite<'_>> {
    let host = host_of(website)?;
    let mut domain = host.trim_end_matches('.');
    while let Some((_, above)) = domain.split_once('.') {
      if let Some((domain, note)) = self.websites.get_key_value(domain) {
        return Some(ReportedWebsite { domain, note });
      }
      domain = above;
    }
    None
  }

  /// The first one in a text. That can be a link, a sentence, or a name such as
  /// alice*example.com.
  pub fn website_in(&self, text: &str) -> Option<ReportedWebsite<'_>> {
    let mut words = text.split(['*', ':']).flat_map(words_of);
    words.find_map(|word| self.website(word))
  }

  pub fn project(&self, id: &str) -> Option<&Project> {
    self.projects.iter().find(|project| project.id == id)
  }

  pub fn project_of(&self, name: &Name) -> Option<&Project> {
    self.project(name.project.as_ref()?)
  }
}

pub fn is_project_id(text: &str) -> bool {
  let is_part = |part: &str| {
    let is_small = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    !part.is_empty() && part.bytes().all(is_small)
  };
  text.len() <= LONGEST_ID && text.split('-').all(is_part)
}

type Entry = Map<String, Value>;

fn text<'a>(entry: &'a Entry, field: &str) -> Option<&'a str> {
  entry.get(field)?.as_str()
}

fn full_text<'a>(entry: &'a Entry, field: &str) -> Option<&'a str> {
  text(entry, field).filter(|text| !text.trim().is_empty())
}

// another kind of link can run a script
fn link(entry: &Entry, field: &str) -> Option<Url> {
  let link = text(entry, field).filter(|link| link.starts_with("https://"))?;
  Url::parse(link).ok()
}

// in the form that a browser gives it
fn host_of(website: &str) -> Option<String> {
  let link = if website.contains("://") {
    Url::parse(website)
  } else {
    Url::parse(&format!("https://{website}"))
  };
  link.ok()?.host_str().map(str::to_owned)
}

// in their order, those that have these texts and say where they come from
fn entries_by<'a>(
  key: &str,
  entries: &'a Value,
  fields: &[&str],
) -> Option<Vec<(String, &'a Entry)>> {
  let mut found: Vec<(String, &Entry)> = Vec::new();
  let mut places: HashMap<&str, usize> = HashMap::new();
  for entry in entries.as_array()?.iter().filter_map(Value::as_object) {
    let has_texts = fields.iter().all(|field| text(entry, field).is_some());
    let is_complete = has_texts && link(entry, "source").is_some();
    let Some(subject) = text(entry, key).filter(|_| is_complete) else {
      continue;
    };
    // the last word about something counts
    match places.get(subject).and_then(|place| found.get_mut(*place)) {
      Some(known) => known.1 = entry,
      None => {
        places.insert(subject, found.len());
        found.push((subject.to_owned(), entry));
      }
    }
  }
  Some(found)
}

fn notes_of(entries: Vec<(String, &Entry)>) -> BTreeMap<String, String> {
  let notes = entries.into_iter().filter_map(|(subject, entry)| {
    let note = plain(text(entry, "note")?, LONGEST_NOTE);
    Some((subject, note))
  });
  notes.collect()
}

fn read_name(entry: &Entry, projects: &[Project]) -> Option<Name> {
  let tags: Vec<&str> = entry
    .get("tags")
    .and_then(Value::as_array)
    .into_iter()
    .flatten()
    .filter_map(Value::as_str)
    .collect();
  let has = |tag: &str| tags.contains(&tag);
  let mut kind = text(entry, "kind")?;
  if VAGUE_KINDS.contains(&kind) {
    let role = tags.iter().find(|tag| ROLES.contains(tag));
    kind = role.copied().unwrap_or(kind);
  }
  let mut name = plain(text(entry, "name")?, LONGEST_NAME);
  // the pages say it before the name
  let warning = " (do not use)";
  let start = name.len().saturating_sub(warning.len());
  if name
    .get(start..)
    .is_some_and(|end| end.eq_ignore_ascii_case(warning))
  {
    name.truncate(start);
  }
  Some(Name {
    name,
    kind: plain(kind, LONGEST_KIND).to_lowercase(),
    project: text(entry, "project")
      .filter(|id| projects.iter().any(|project| project.id == **id))
      .map(str::to_owned),
    is_unsafe: has("do-not-use"),
    is_old: has("old"),
    needs_memo: has("memo-required"),
  })
}

fn read_award(entry: &Value) -> Option<Award> {
  let entry = entry.as_object()?;
  Some(Award {
    program: full_text(entry, "program")?.to_owned(),
    round: plain(full_text(entry, "round")?, LONGEST_ROUND),
    source: link(entry, "source")?,
  })
}

fn read_project(
  entry: &Value,
  owned: &mut HashMap<&str, Vec<String>>,
  base: &Url,
) -> Option<Project> {
  let entry = entry.as_object()?;
  let id = text(entry, "id").filter(|id| is_project_id(id))?;
  let [name, kind, about] = ["name", "kind", "about"].map(|field| full_text(entry, field));
  let (name, kind, about) = (name?, kind?, about?);
  let addresses = owned.remove(id).unwrap_or_default();
  let funding = entry.get("funding").and_then(Value::as_array);
  let funding: Vec<Award> = funding
    .into_iter()
    .flatten()
    .filter_map(read_award)
    .collect();
  // one of the two has to show that it is real
  if addresses.is_empty() && funding.is_empty() {
    return None;
  }
  let mut tokens: Vec<Token> = Vec::new();
  let given = entry.get("tokens").and_then(Value::as_array);
  for token in given.into_iter().flatten().filter_map(Value::as_str) {
    let own = read_token(token).filter(|token| addresses.contains(&token.issuer));
    tokens.extend(own.filter(|token| !tokens.contains(token)));
  }
  let place = format!("{}/", base.as_str().trim_end_matches('/'));
  let is_own = |logo: &Url| logo.as_str().starts_with(&place);
  let given = entry.get("token_logos").and_then(Value::as_object);
  let token_logos = given.into_iter().flat_map(|logos| {
    let logo_of = |id: &String| link(logos, id).filter(is_own);
    let named = logos.keys().map(move |id| (read_token(id), logo_of(id)));
    named.filter_map(|(token, logo)| Some((token?, logo?)))
  });
  Some(Project {
    id: id.to_owned(),
    name: plain(name, LONGEST_NAME),
    kind: plain(kind, LONGEST_KIND),
    about: plain(about, LONGEST_ABOUT),
    website: link(entry, "website"),
    logo: link(entry, "logo").filter(is_own),
    token_logos: token_logos.collect(),
    tokens,
    addresses,
    funding,
    is_gone: entry.get("gone") == Some(&Value::Bool(true)),
  })
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::examples::{cases, list};
  use serde_json::json;

  const EXCHANGE: &str = "GASTAO2GKFOGO4T5RCJZ5KNUX7FNLYHL6YAQYFZCFU4EGTSZMRXXUDB4";
  const MUXED: &str = "MASTAO2GKFOGO4T5RCJZ5KNUX7FNLYHL6YAQYFZCFU4EGTSZMRXXUAAAAAAAAAAQNANCS";
  const OTHER: &str = "GBFFKYDLO2AYZF5CVW4MHTWZ4TX7UBIQDMTDCPCHKJOWQ436RGKJ7CTF";
  const CONTRACT: &str = "CCM2JL52YXINXZXR7QDREHJIGM7ESVC7NJ2YBC4WUGWLPQWN3DR65MAC";

  fn base() -> Url {
    Url::parse("https://list.example/labels").unwrap()
  }

  fn read(body: &Value) -> Option<List> {
    List::read(body.to_string().as_bytes(), &base())
  }

  fn known(address: &str) -> Value {
    json!({"address": address, "name": "Swap", "kind": "protocol", "source": "https://a.example", "project": "swap"})
  }

  #[test]
  fn an_answer_without_names_is_no_list() {
    let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
    for body in [
      "",
      "<html>",
      "{}",
      "[]",
      "null",
      r#"{"names":[],"reports":[],"projects":[]}"#,
      r#"{"names":"none","reports":[]}"#,
      r#"{"names":[null, 7, {}],"reports":[]}"#,
      deep.as_str(),
      "\u{0}\u{1}",
    ] {
      assert_eq!(List::read(body.as_bytes(), &base()), None, "{body}");
    }
    let half = json!({"names": [known(EXCHANGE)], "reports": []}).to_string();
    let half = half.get(..half.len() / 2).unwrap();
    assert_eq!(List::read(half.as_bytes(), &base()), None);
  }

  #[test]
  fn a_wrong_entry_leaves_out_itself_alone() {
    let list = List::read(cases()["list"].to_string().as_bytes(), &base()).unwrap();
    assert_eq!(list.names.len(), 13);
    assert_eq!(list.reports.len(), 2);
    let websites: Vec<&String> = list.websites.keys().collect();
    assert_eq!(websites, ["bad.example", "xn--bcher-kva.example"]);
    let ids: Vec<&str> = list.projects.iter().map(|one| one.id.as_str()).collect();
    // without an address the proof of an award is enough, but not its name
    assert_eq!(
      ids,
      ["big-bank", "swap", "cheap-loans", "new-library", "old-game"]
    );
    let library = list.project("new-library").unwrap();
    assert!(library.addresses.is_empty() && !library.is_gone);
    assert_eq!(library.funding.len(), 1);
    assert!(list.project("old-game").unwrap().is_gone);
    let swap = list.project("swap").unwrap();
    assert_eq!(swap.tokens.len(), 1);
    assert_eq!(swap.contracts().count(), 3);
    assert_eq!(swap.addresses.len(), 5);
    assert_eq!(list.project("cheap-loans").unwrap().website, None);
  }

  #[test]
  fn a_reported_website_is_found_in_a_text_as_in_the_app() {
    let (cases, list) = (cases(), list());
    let websites = cases["websites"].as_array().unwrap();
    assert!(websites.len() > 20);
    for case in websites {
      let text = case["text"].as_str().unwrap();
      let found = list.website_in(text).map(|website| website.domain);
      assert_eq!(found, case["domain"].as_str(), "{text}");
    }
  }

  #[test]
  fn a_report_is_about_a_website_and_all_below_it() {
    let list = list();
    for (website, is_reported) in [
      ("bad.example", true),
      ("pay.now.BAD.example.", true),
      ("https://www.bad.example:8443/claim?to=1#now", true),
      ("http://good.example@bad.example/", true),
      ("bad.example/good.example", true),
      ("https://good.example/bad.example", false),
      ("bad.example is bad", false),
      ("bad.example@good.example", false),
      ("notbad.example", false),
      ("example", false),
      ("", false),
    ] {
      assert_eq!(list.website(website).is_some(), is_reported, "{website}");
    }
    let without = read(&json!({"names": [known(EXCHANGE)], "reports": [], "domains": "none"}));
    assert_eq!(without.unwrap().website("bad.example"), None);
  }

  #[test]
  fn an_m_address_has_the_name_of_its_account() {
    let list = read(&json!({"names": [known(EXCHANGE)], "reports": []})).unwrap();
    assert_eq!(list.mark(MUXED).name.unwrap().name, "Swap");
    assert!(list.mark(OTHER).name.is_none());
  }

  #[test]
  fn the_last_word_about_an_address_counts_in_the_first_place() {
    let mut last = known(EXCHANGE);
    last["name"] = json!("Later");
    let project = json!({"id": "swap", "name": "Swap", "kind": "defi", "about": "Swaps."});
    let body = json!({
      "names": [known(EXCHANGE), known(CONTRACT), last],
      "reports": [],
      "projects": [project],
    });
    let list = read(&body).unwrap();
    assert_eq!(list.mark(EXCHANGE).name.unwrap().name, "Later");
    let swap = list.project("swap").unwrap();
    assert_eq!(swap.addresses, [EXCHANGE, CONTRACT]);
  }

  #[test]
  fn a_logo_comes_from_the_place_of_the_list() {
    for (logo, is_taken) in [
      ("https://list.example/labels/logos/swap.png", true),
      ("https://list.example/labels/../swap.png", false),
      ("https://list.example/labelsx/swap.png", false),
      ("https://other.example/labels/swap.png", false),
      ("http://list.example/labels/logos/swap.png", false),
    ] {
      let project =
        json!({"id": "swap", "name": "Swap", "kind": "defi", "about": "Swaps.", "logo": logo});
      let body = json!({"names": [known(CONTRACT)], "reports": [], "projects": [project]});
      let list = read(&body).unwrap();
      let taken = list.project("swap").unwrap().logo.is_some();
      assert_eq!(taken, is_taken, "{logo}");
    }
  }

  #[test]
  fn a_token_can_have_a_logo_of_its_own() {
    let [own, lent, elsewhere] = ["OWN", "LENT", "ELSE"].map(|code| format!("{code}-{OTHER}"));
    let place = "https://list.example/labels/logos";
    let project = json!({
      "id": "swap", "name": "Swap", "kind": "defi", "about": "Swaps.",
      "logo": format!("{place}/swap.png"),
      "token_logos": {
        &own: format!("{place}/{own}.png"),
        &elsewhere: "https://other.example/else.png",
        "none": format!("{place}/none.png"),
      },
    });
    let body = json!({"names": [known(CONTRACT)], "reports": [], "projects": [project]});
    let list = read(&body).unwrap();
    let swap = list.project("swap").unwrap();
    for (token, logo) in [(&own, own.as_str()), (&lent, "swap"), (&elsewhere, "swap")] {
      let logo_of = swap.logo_of(&read_token(token).unwrap()).unwrap();
      assert_eq!(logo_of.as_str(), format!("{place}/{logo}.png"));
    }
  }

  #[test]
  fn a_project_id_can_stand_in_an_address() {
    for (id, is_one) in [
      ("swap", true),
      ("a1-b2-c3", true),
      ("", false),
      ("-a", false),
      ("a--b", false),
      ("A", false),
      ("a/b", false),
      ("a\u{e9}", false),
    ] {
      assert_eq!(is_project_id(id), is_one, "{id}");
    }
    assert!(is_project_id(&"a".repeat(40)));
    assert!(!is_project_id(&"a".repeat(41)));
  }
}
