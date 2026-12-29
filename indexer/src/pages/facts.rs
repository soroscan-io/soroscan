//! What a page says to whoever cannot run the app.
//!
//! A number that is not known is left out. A warning stands before all else and
//! nothing beside it makes it smaller: the sentence about such an address is
//! the warning alone.

use super::address::{Asked, Network, Place, Token, contract_key, is_account, picture_path};
use super::horizon::Fact;
use super::html::{Head, Markup};
use super::index::{Numbers, Use};
use super::list::{List, Mark, Name, Project, ReportedWebsite};
use super::operation::Piece;
use super::texts::{self, Text, award_word, is_in, text_of, who_it_is};
use super::words::{count, day, grouped, large, moment, month, plain, short};

// what every page has that is not about one thing
const PICTURE: &str = "https://soroscan.io/og-image.png";
const LONGEST_ABOUT: usize = 120;
const LISTED: usize = 100;
const LISTED_AT_HOME: usize = 10;

/// All that is known when a page is written.
pub struct Known<'a> {
  pub list: &'a List,
  pub numbers: &'a Numbers,
  /// Of a contract that was not counted beforehand.
  pub used: Option<&'a Use>,
  pub fact: Option<&'a Fact>,
}

/// What a page has to say besides its title.
#[derive(Default)]
struct Said {
  /// Takes the place of the general description.
  sentence: Option<String>,
  body: Markup,
  /// The body says the sentence itself, with links in it.
  is_linked: bool,
  /// It is certain that nothing is there.
  is_missing: bool,
}

pub struct Page<'a> {
  pub asked: &'a Asked,
  pub known: &'a Known<'a>,
  pub list: &'a List,
}

impl<'a> Page<'a> {
  pub fn new(asked: &'a Asked, known: &'a Known<'a>) -> Self {
    let list = known.list;
    Self { asked, known, list }
  }

  pub fn write(&self) -> (Head, Markup) {
    let place = &self.asked.place;
    let Text { title, description } = text_of(place, self.list);
    let Said {
      sentence,
      body,
      is_linked,
      is_missing,
    } = self.said(place);
    let description = sentence.unwrap_or(description);
    let path = place.path();
    let path = path.filter(|_| !is_missing && self.is_there(place));
    let mut out = Markup::default();
    out.raw("<div id=\"facts\">\n<nav>");
    self.link(&mut out, &Place::Home, "Soroscan");
    if self.asked.network == Network::Mainnet {
      out.raw(" ");
      self.link(&mut out, &Place::Contracts, "Contracts");
      out.raw(" ");
      self.link(&mut out, &Place::Projects(None), "Projects");
    }
    out.raw("</nav>\n<main>\n<h1><bdi>").text(&title);
    out.raw("</bdi></h1>\n");
    if !is_linked {
      out.raw("<p>").text(&description).raw("</p>\n");
    }
    out.add(&body).raw("</main>\n</div>");
    let origin = self.asked.network.origin();
    let card = path.as_ref().and_then(|path| Some((path, self.card()?)));
    let head = Head {
      title: if *place == Place::Home {
        title
      } else {
        format!("{title} - Soroscan")
      },
      description,
      is_public: path.is_some() && self.is_lasting(place),
      url: format!("{origin}{}", path.as_deref().unwrap_or("/")),
      picture: card.map_or_else(
        || PICTURE.to_owned(),
        |(path, card)| format!("{origin}{}?v={}", picture_path(path), card.version()),
      ),
    };
    (head, out)
  }

  // what only the main network has, and only for what the list names
  fn is_there(&self, place: &Place) -> bool {
    let is_main = self.asked.network == Network::Mainnet;
    match place {
      Place::Contracts | Place::PostQuantum | Place::Projects(_) => is_main,
      Place::Project(id) => self.list.project(id).is_some(),
      Place::Home
      | Place::Account(_)
      | Place::Contract(_)
      | Place::Xlm
      | Place::Token(_)
      | Place::TokensNamed(_)
      | Place::Transaction(_)
      | Place::Ledger(_)
      | Place::Secret(_)
      | Place::Invalid(_)
      | Place::Unknown => true,
    }
  }

  // testnet starts over a few times a year, and these are gone then
  fn is_lasting(&self, place: &Place) -> bool {
    self.asked.network != Network::Testnet
      || !matches!(
        place,
        Place::Account(_) | Place::Transaction(_) | Place::Ledger(_)
      )
  }

  fn said(&self, place: &Place) -> Said {
    match place {
      Place::Home => self.home(),
      Place::Contracts => self.contracts(),
      Place::PostQuantum => self.post_quantum(),
      Place::Projects(tab) => self.projects(tab.unwrap_or("all")),
      Place::Project(id) => match self.list.project(id) {
        Some(project) => self.project(project),
        None => Said::default(),
      },
      Place::Account(address) => self.account(address),
      Place::Contract(address) => self.contract(address),
      Place::Token(token) => self.token(token),
      Place::TokensNamed(code) => self.tokens_named(code),
      Place::Transaction(hash) => self.transaction(hash),
      Place::Ledger(sequence) => self.ledger(*sequence),
      Place::Xlm => Said::default(),
      Place::Secret(_) | Place::Invalid(_) | Place::Unknown => {
        let mut body = Markup::default();
        body.raw("<p>If you typed the address, check it for a mistake. If you pasted it, check that all of it was copied.</p>\n");
        Said {
          body,
          ..Said::default()
        }
      }
    }
  }

  fn link(&self, out: &mut Markup, place: &Place, text: &str) {
    let path = place.path().unwrap_or_else(|| "/".to_owned());
    out.link(&format!("{}{path}", self.asked.prefix), text);
  }

  pub fn use_of(&self, address: &str) -> Option<&Use> {
    let counted = self.known.numbers.uses.get(address);
    let asked = self.known.used;
    let is_asked = self.asked.place == Place::Contract(address.to_owned());
    // one that nobody called looks like one that is not there
    let was_called = |used: &&Use| used.calls > 0 || used.since.is_some();
    counted.or_else(|| asked.filter(|_| is_asked).filter(was_called))
  }

  /// A website that was reported, and what this page has to do with it.
  pub fn reported_website(&self) -> Option<(&'static str, ReportedWebsite<'a>)> {
    let (whose, website) = match self.known.fact? {
      Fact::Account { website, .. } => (
        "that this account names",
        self.list.website(website.as_deref()?),
      ),
      Fact::Token { website, .. } => ("of this token", self.list.website(website.as_deref()?)),
      Fact::Transaction { memo, .. } => ("in the memo", self.list.website_in(memo.as_deref()?)),
      Fact::Ledger { .. } | Fact::Missing | Fact::TooOld => return None,
    };
    Some((whose, website?))
  }

  // the title keeps silent about it, because it is known only after a question
  fn website_warning(&self) -> Option<String> {
    let (whose, website) = self.reported_website()?;
    Some(texts::website_warning(whose, website))
  }

  fn home(&self) -> Said {
    let mut body = Markup::default();
    if let Some(day) = &self.known.numbers.day {
      body.raw("<h2>Most called contracts in 24 hours</h2>\n<ul>\n");
      for called in day.busiest.iter().take(LISTED_AT_HOME) {
        let calls = called.calls.try_into().unwrap_or(0);
        self.called(&mut body, &called.contract, calls, &called.function);
      }
      body.raw("</ul>\n");
    }
    if !self.list.projects.is_empty() {
      body.raw("<h2>Projects on Stellar</h2>\n<ul>\n");
      for project in &self.list.projects {
        body.raw("<li>");
        self.project_link(&mut body, project);
        body.raw("</li>\n");
      }
      body.raw("</ul>\n");
    }
    body.raw("<p>");
    self.link(&mut body, &Place::Xlm, "XLM");
    body.raw(" is the coin of the network.</p>\n");
    Said {
      body,
      ..Said::default()
    }
  }

  // one contract of a list, with how much it is used
  fn called(&self, out: &mut Markup, address: &str, calls: u64, function: &str) {
    out.raw("<li>");
    let (warning, name) = self.mention(address);
    out.text(warning);
    self.link(out, &Place::Contract(address.to_owned()), &name);
    out.text(&format!(": {}", count(calls, "call")));
    if !function.is_empty() {
      out.raw(", the most with <bdi>").text(&plain(function, 32));
      out.raw("</bdi>");
    }
    out.raw("</li>\n");
  }

  fn project_link(&self, out: &mut Markup, project: &Project) {
    self.link(out, &Place::Project(project.id.clone()), &project.name);
  }

  fn contracts(&self) -> Said {
    let Some(day) = &self.known.numbers.day else {
      return Said::default();
    };
    let verb = if day.contracts == 1 { "was" } else { "were" };
    let sentence = format!(
      "{} on Stellar {verb} called {} in 24 hours. See which are called the most, which are rising and which are new.",
      count(day.contracts, "contract"),
      count(day.calls, "time"),
    );
    let mut body = Markup::default();
    body.raw("<p>Counted up to ").text(&moment(day.to));
    body.raw(".</p>\n<h2>The most called ones</h2>\n<ul>\n");
    for called in day.busiest.iter().take(LISTED) {
      let calls = called.calls.try_into().unwrap_or(0);
      self.called(&mut body, &called.contract, calls, &called.function);
    }
    body.raw("</ul>\n<p>");
    self.link(
      &mut body,
      &Place::PostQuantum,
      "Post-quantum signatures on Stellar",
    );
    body.raw("</p>\n");
    Said {
      sentence: Some(sentence),
      body,
      ..Said::default()
    }
  }

  fn post_quantum(&self) -> Said {
    let Some(report) = &self.known.numbers.post_quantum else {
      return Said::default();
    };
    let totals = &report.totals;
    let sentence = format!(
      "{} on Stellar made {} with ML-DSA, designed to resist quantum computers. See which, and the {} that can check them.",
      count(totals.accounts, "smart account"),
      count(totals.signatures, "post-quantum signature"),
      count(totals.contracts, "contract"),
    );
    let mut body = Markup::default();
    body.raw("<h2>The accounts that signed last</h2>\n<ul>\n");
    for signed in report.accounts.iter().take(LISTED) {
      body.raw("<li>");
      let (warning, name) = self.mention(&signed.account);
      body.text(warning);
      self.link(&mut body, &Place::Contract(signed.account.clone()), &name);
      let signatures = count(signed.signatures, "signature");
      let last = day(signed.last_signed_at);
      body.text(&format!(": {signatures}, the last on {last}"));
      body.raw("</li>\n");
    }
    body.raw("</ul>\n");
    Said {
      sentence: Some(sentence),
      body,
      ..Said::default()
    }
  }

  // all contracts of a project together; None unless each one was counted
  pub fn total(&self, project: &Project) -> Option<Use> {
    let mut used = project.contracts().map(|address| self.use_of(address));
    let first = Use {
      function: None,
      ..used.next()??.clone()
    };
    used.try_fold(first, |total, used| {
      let used = used?;
      Some(Use {
        calls: total.calls.saturating_add(used.calls),
        since: total.since.into_iter().chain(used.since).min(),
        ..total
      })
    })
  }

  fn projects(&self, tab: &str) -> Said {
    let mut shown: Vec<(Option<u64>, &Project)> = self
      .list
      .projects
      .iter()
      .filter(|project| is_in(tab, project))
      .map(|project| (self.total(project).map(|used| used.calls), project))
      .collect();
    // the order of the list stays for those that are called as often
    shown.sort_by_key(|(calls, _)| std::cmp::Reverse(calls.unwrap_or(0)));
    let mut body = Markup::default();
    if !shown.is_empty() {
      body.raw("<ul>\n");
      for (calls, project) in shown {
        body.raw("<li>");
        self.project_link(&mut body, project);
        body.raw(": <bdi>").text(&project.about).raw("</bdi>");
        if let Some(calls) = calls.filter(|calls| *calls > 0) {
          let calls = format!(
            " Its contracts were called {} in 7 days.",
            count(calls, "time")
          );
          body.text(&calls);
        }
        body.raw("</li>\n");
      }
      body.raw("</ul>\n");
    }
    Said {
      body,
      ..Said::default()
    }
  }

  fn project(&self, project: &Project) -> Said {
    let contracts = project.contracts().count();
    let total = self.total(project);
    let is_used = |used: &&Use| used.calls > 0;
    let sentence = total.as_ref().filter(is_used).map(|used| {
      let Text { description, .. } = text_of(&self.asked.place, self.list);
      let whose = if contracts == 1 {
        "The contract was"
      } else {
        "The contracts were"
      };
      let calls = count(used.calls, "time");
      format!("{description} {whose} called {calls} in 7 days.")
    });

    let mut body = Markup::default();
    if project.about.chars().count() > LONGEST_ABOUT {
      body
        .raw("<p><bdi>")
        .text(&project.about)
        .raw("</bdi></p>\n");
    }
    if let Some(website) = &project.website {
      body.raw("<p>");
      body.link(website.as_str(), website.host_str().unwrap_or_default());
      body.raw("</p>\n");
    }
    if let Some(used) = &total {
      use_table(&mut body, used);
    }
    if contracts > 0 {
      body.raw("<h2>Contracts</h2>\n<ul>\n");
      let mut used: Vec<(&String, Option<&Use>)> = project
        .contracts()
        .map(|address| (address, self.use_of(address)))
        .collect();
      used.sort_by_key(|(_, used)| std::cmp::Reverse(used.map_or(0, |used| used.calls)));
      for (address, used) in used {
        match used {
          Some(used) => {
            let function = used.function.as_deref().unwrap_or_default();
            self.called(&mut body, address, used.calls, function);
          }
          None => self.item(&mut body, address),
        }
      }
      body.raw("</ul>\n");
    }
    if !project.tokens.is_empty() {
      body.raw("<h2>Tokens</h2>\n<ul>\n");
      for token in &project.tokens {
        self.token_item(&mut body, token);
      }
      body.raw("</ul>\n");
    }
    let mut accounts = project.accounts(self.list).peekable();
    if accounts.peek().is_some() {
      body.raw("<h2>Accounts</h2>\n<ul>\n");
      for address in accounts {
        self.item(&mut body, address);
      }
      body.raw("</ul>\n");
    }
    let mut awards = project.community_awards().peekable();
    if awards.peek().is_some() {
      body.raw("<h2>Funding</h2>\n<ul>\n");
      for award in awards {
        let name = format!("{}, {}", award_word(award), award.round);
        body.raw("<li>Stellar Community Fund: ");
        body.link(award.source.as_str(), &name);
        body.raw("</li>\n");
      }
      body.raw("</ul>\n");
    }
    Said {
      sentence,
      body,
      ..Said::default()
    }
  }

  fn item(&self, out: &mut Markup, address: &str) {
    let (warning, name) = self.mention(address);
    out.raw("<li>").text(warning);
    self.link(out, &place_of(address).unwrap_or(Place::Home), &name);
    out.raw("</li>\n");
  }

  fn token_item(&self, out: &mut Markup, token: &Token) {
    let (warning, issuer) = self.mention(&token.issuer);
    out.raw("<li>");
    self.link(out, &Place::Token(token.clone()), &token.code);
    out.raw(" by ").text(warning).raw("<bdi>").text(&issuer);
    out.raw("</bdi></li>\n");
  }

  // the whole id, which people look for, and what the list says about it
  fn about_address(&self, out: &mut Markup, address: &str, name: Option<&Name>) {
    out.raw("<p>").text(address).raw("</p>\n");
    let Some(name) = name else {
      return;
    };
    if name.needs_memo {
      out
        .raw("<p>Payments to this address need a memo. Without it the money may not arrive.</p>\n");
    }
    if let Some(project) = self.list.project_of(name) {
      out.raw("<p>Project: ");
      self.project_link(out, project);
      out.raw("</p>\n");
    }
  }

  fn account(&self, address: &str) -> Said {
    let mark = self.list.mark(address);
    let mut body = Markup::default();
    self.about_address(&mut body, address, mark.name);
    let holds = match self.known.fact {
      Some(Fact::Account { xlm, tokens, .. }) => {
        let others = match tokens {
          0 => String::new(),
          1 => " and 1 other token".to_owned(),
          tokens => format!(" and {} other tokens", grouped(tokens)),
        };
        Some(format!("holds {} XLM{others}", large(*xlm)))
      }
      _ => None,
    };
    let warning = texts::warning("account", mark);
    let warning = warning.or_else(|| self.website_warning());
    let sentence = warning.or_else(|| {
      let holds = holds?;
      Some(match mark.name {
        Some(name) => format!("{} It {holds}.", who_it_is(name, "account", self.list)),
        None => format!("This account on Stellar {holds}."),
      })
    });
    Said {
      sentence,
      body,
      ..Said::default()
    }
  }

  fn contract(&self, address: &str) -> Said {
    let mark = self.list.mark(address);
    let used = self.use_of(address);
    let mut body = Markup::default();
    self.about_address(&mut body, address, mark.name);
    if let Some(used) = used {
      use_table(&mut body, used);
    }
    let sentence = texts::warning("contract", mark).or_else(|| {
      let used = use_sentence(used?);
      Some(match mark.name {
        Some(name) => format!("{} {used}", who_it_is(name, "contract", self.list)),
        None => format!("A smart contract on Stellar. {used}"),
      })
    });
    Said {
      sentence,
      body,
      ..Said::default()
    }
  }

  fn token(&self, token: &Token) -> Said {
    let mark = self.list.mark(&token.issuer);
    let mut body = Markup::default();
    let (warning, issuer) = self.mention(&token.issuer);
    body.raw("<p>Issued by ").text(warning);
    self.link(&mut body, &Place::Account(token.issuer.clone()), &issuer);
    body.raw(", ").text(&token.issuer).raw("</p>\n");
    let project = self
      .list
      .projects
      .iter()
      .find(|project| project.tokens.contains(token));
    if let Some(project) = project {
      body.raw("<p>Project: ");
      self.project_link(&mut body, project);
      body.raw("</p>\n");
    }
    let numbers = match self.known.fact {
      Some(Fact::Token {
        holders, supply, ..
      }) => Some(format!(
        "{} on Stellar, issued by {issuer}. It has {} and a supply of {}.",
        token.code,
        count(*holders, "holder"),
        large(*supply),
      )),
      _ => None,
    };
    let warning = texts::warning("token", mark);
    let warning = warning.or_else(|| self.website_warning());
    let sentence = warning.or(numbers);
    Said {
      sentence,
      body,
      is_missing: self.known.fact == Some(&Fact::Missing),
      ..Said::default()
    }
  }

  // those that the list knows, because hundreds can have the same name
  fn tokens_named(&self, code: &str) -> Said {
    let mut body = Markup::default();
    let mut known = self
      .list
      .projects
      .iter()
      .flat_map(|project| &project.tokens)
      .filter(|token| token.code == code)
      .peekable();
    if known.peek().is_some() {
      body.raw("<h2>Those of known projects</h2>\n<ul>\n");
      for token in known {
        self.token_item(&mut body, token);
      }
      body.raw("</ul>\n");
    }
    Said {
      body,
      ..Said::default()
    }
  }

  fn transaction(&self, hash: &str) -> Said {
    let mut body = Markup::default();
    let Some(Fact::Transaction {
      did,
      succeeded,
      ledger,
      closed_at,
      ..
    }) = self.known.fact
    else {
      body.raw("<p>").text(hash).raw("</p>\n");
      return Said {
        body,
        is_missing: self.known.fact == Some(&Fact::Missing),
        ..Said::default()
      };
    };
    let parts = self.parts(did);
    let end = if *succeeded { "succeeded" } else { "failed" };
    let end = format!("The transaction {end} on {}.", moment(*closed_at));
    body.raw("<p>");
    for (place, (text, target)) in parts.iter().enumerate() {
      if place > 0 {
        body.raw(" ");
      }
      match target {
        Some(target) => self.link(&mut body, target, text),
        None => {
          body.text(text);
        }
      }
    }
    body.raw(". ").text(&end).raw("</p>\n<p>").text(hash);
    body.raw("</p>\n<p>In ledger ");
    self.link(&mut body, &Place::Ledger(*ledger), &grouped(ledger));
    body.raw("</p>\n");
    let texts: Vec<&str> = parts.iter().map(|(text, _)| text.as_str()).collect();
    let warning = self.website_warning();
    Said {
      is_linked: warning.is_none(),
      sentence: Some(warning.unwrap_or_else(|| format!("{}. {end}", texts.join(" ")))),
      body,
      ..Said::default()
    }
  }

  fn ledger(&self, sequence: u32) -> Said {
    let is_ahead = self.known.numbers.is_ahead(sequence);
    let Some(Fact::Ledger {
      succeeded,
      failed,
      operations,
      closed_at,
    }) = self.known.fact
    else {
      return Said {
        is_missing: is_ahead || self.known.fact == Some(&Fact::Missing),
        ..Said::default()
      };
    };
    let transactions = count(succeeded.saturating_add(*failed), "transaction");
    let of_which = if *failed > 0 {
      format!(", of which {} failed,", grouped(failed))
    } else {
      String::new()
    };
    let sentence = format!(
      "Stellar ledger {} closed on {}. It has {transactions}{of_which} and {}.",
      grouped(sequence),
      moment(*closed_at),
      count(*operations, "operation"),
    );
    Said {
      sentence: Some(sentence),
      ..Said::default()
    }
  }

  /// What to call an address in a sentence, and what to say before it.
  pub fn mention(&self, address: &str) -> (&'static str, String) {
    let Mark { name, report } = self.list.mark(address);
    let warning = match name {
      _ if report.is_some() => "reported address ",
      Some(name) if name.is_unsafe => "do-not-use address ",
      _ => "",
    };
    let name = name.map_or_else(|| short(address, 4), |name| name.name.clone());
    (warning, name)
  }

  // the parts of a sentence, some of which lead to a page
  pub fn parts(&self, pieces: &[Piece]) -> Vec<(String, Option<Place>)> {
    let mut parts: Vec<(String, Option<Place>)> = Vec::new();
    let address = |parts: &mut Vec<_>, address: &str| match place_of(address) {
      Some(place) => {
        let (warning, name) = self.mention(address);
        if !warning.is_empty() {
          parts.push((warning.trim_end().to_owned(), None));
        }
        parts.push((name, Some(place)));
      }
      None => parts.push(("somebody".to_owned(), None)),
    };
    for piece in pieces {
      match piece {
        Piece::Text(text) => parts.push((text.clone(), None)),
        Piece::Address(value) => address(&mut parts, value),
        Piece::Token { issuer: None, .. } => {
          parts.push(("XLM".to_owned(), Some(Place::Xlm)));
        }
        Piece::Token {
          code,
          issuer: Some(issuer),
          is_named,
        } => {
          let token = Token {
            code: code.clone(),
            issuer: issuer.clone(),
          };
          let place = is_account(issuer).then_some(Place::Token(token));
          parts.push((code.clone(), place));
          if !is_named {
            parts.push(("by".to_owned(), None));
            address(&mut parts, issuer);
          }
        }
      }
    }
    // a sentence begins with a capital letter, but a name stays as it is
    if let Some((first, None)) = parts.first_mut()
      && let Some(letter) = first.get(..1).map(str::to_ascii_uppercase)
    {
      first.replace_range(..1, &letter);
    }
    parts
  }
}

fn place_of(address: &str) -> Option<Place> {
  if is_account(address) {
    return Some(Place::Account(address.to_owned()));
  }
  contract_key(address).map(|_| Place::Contract(address.to_owned()))
}

fn use_table(out: &mut Markup, used: &Use) {
  out.raw("<dl>\n");
  if used.is_counted() {
    out.raw("<dt>Calls in 7 days</dt><dd>");
    out.text(&grouped(used.calls)).raw("</dd>\n");
  }
  if let Some(function) = &used.function {
    out.raw("<dt>Most called function</dt><dd><bdi>");
    out.text(&plain(function, 32)).raw("</bdi></dd>\n");
  }
  if let Some(since) = used.since {
    out.raw("<dt>In use since</dt><dd>").text(&month(since));
    out.raw("</dd>\n");
  }
  out
    .raw("<dt>Counted up to</dt><dd>")
    .text(&moment(used.until));
  out.raw("</dd>\n</dl>\n");
}

fn use_sentence(used: &Use) -> String {
  let Use {
    calls,
    function,
    since,
    until,
  } = used;
  let first = since.map(month);
  match (calls, first) {
    (0, None) => "No transaction has called it directly so far.".to_owned(),
    (0, Some(first)) if !used.is_counted() => format!("The first call was in {first}."),
    (0, Some(first)) => {
      let until = day(*until);
      format!(
        "No transaction called it directly in the 7 days before {until}. The first call was in {first}."
      )
    }
    (calls, first) => {
      let calls = count(calls, "time");
      let most = function
        .as_ref()
        .map(|function| format!(", the most with {}", plain(function, 32)))
        .unwrap_or_default();
      let since = first
        .map(|first| format!(", and is in use since {first}"))
        .unwrap_or_default();
      format!("It was called {calls} in 7 days{most}{since}.")
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::address::pictured;
  use crate::pages::examples::{
    EXCHANGE, HASH, NOBODY, OLD_DESK, OLD_POOL, ROUTER, SCAM, UNKNOWN, UNSAFE, asked, at, cases,
    list, numbers, used,
  };
  use serde_json::Value;

  fn page(path: &str, used: Option<Use>, fact: Option<&Fact>) -> (Head, String) {
    let (list, numbers) = (list(), numbers());
    let known = Known {
      list: &list,
      numbers: &numbers,
      used: used.as_ref(),
      fact,
    };
    let (head, markup) = Page::new(&asked(path, &list), &known).write();
    (head, markup.as_str().to_owned())
  }

  // the facts as somebody reads them
  fn read(markup: &str) -> String {
    let mut out = String::new();
    for part in markup.split('<').skip(1) {
      let (tag, text) = part.split_once('>').unwrap();
      let is_inline = matches!(tag, "bdi" | "/bdi" | "/a") || tag.starts_with("a href=");
      if !is_inline {
        out.push('\n');
      }
      out.push_str(text.trim_end_matches('\n'));
    }
    let lines = out.lines().filter(|line| !line.is_empty());
    lines.collect::<Vec<_>>().join("\n")
  }

  #[test]
  fn a_page_about_one_thing_has_its_own_picture() {
    let list = list();
    let fund = "/asset/FUND-GBFFKYDLO2AYZF5CVW4MHTWZ4TX7UBIQDMTDCPCHKJOWQ436RGKJ7CTF";
    let account = format!("/account/{EXCHANGE}");
    let contract = format!("/contract/{ROUTER}");
    for path in [&account, &contract, fund, "/asset/XLM", "/project/swap"] {
      let (head, _) = page(path, None, None);
      let start = format!("https://soroscan.io/preview{path}.png?v=");
      assert!(head.picture.starts_with(&start), "{}", head.picture);
      let picture = asked(&head.picture, &list);
      assert_eq!(picture.place, Place::Unknown);
      let url = reqwest::Url::parse(&head.picture).unwrap();
      let of_page = asked(pictured(url.path()).unwrap(), &list);
      assert_eq!(of_page, asked(path, &list));
    }
    let hash = format!("/tx/{HASH}");
    let missing = Some(&Fact::Missing);
    for (path, fact) in [
      ("/", None),
      ("/contracts", None),
      ("/contracts/post-quantum", None),
      ("/projects?tab=defi", None),
      ("/asset/FUND", None),
      ("/project/nothing", None),
      ("/nothing", None),
      ("/ledger/66221000", None),
      (&hash, None),
      (&hash, missing),
      (fund, missing),
    ] {
      let (head, _) = page(path, None, fact);
      assert_eq!(head.picture, "https://soroscan.io/og-image.png", "{path}");
    }
    let path = format!("https://testnet.soroscan.io{account}");
    let start = format!("https://testnet.soroscan.io/preview{account}.png?v=");
    assert!(page(&path, None, None).0.picture.starts_with(&start));
  }

  #[test]
  fn a_contract_tells_how_much_it_is_used() {
    let since = Some("2024-03-05T10:00:00Z");
    for (used, says) in [
      (
        used(1_234_567, "swap", since),
        "It was called 1,234,567 times in 7 days, the most with swap, and is in use since Mar 2024.",
      ),
      (used(1, "", None), "It was called 1 time in 7 days."),
      (
        used(0, "", since),
        "No transaction called it directly in the 7 days before Dec 28, 2026. The first call was in Mar 2024.",
      ),
      (
        used(0, "", Some("2026-12-28T01:00:00Z")),
        "The first call was in Dec 2026.",
      ),
    ] {
      let is_too_new = used.since > Some(used.until);
      let (head, markup) = page(&format!("/contract/{UNKNOWN}"), Some(used), None);
      let wanted = format!("A smart contract on Stellar. {says}");
      assert_eq!(head.description, wanted);
      assert!(head.is_public);
      assert_eq!(markup.contains("Calls in 7 days"), !is_too_new, "{says}");
    }
    let (head, markup) = page(&format!("/contract/{ROUTER}"), None, None);
    assert_eq!(
      head.description,
      "Swap router is a router contract of Swap on Stellar. It was called 1,234,567 times in 7 days, the most with swap, and is in use since Mar 2024."
    );
    assert!(markup.contains(r#"<p>Project: <a href="/project/swap"><bdi>Swap</bdi></a></p>"#));
    let (head, _) = page(&format!("/contract/{OLD_POOL}"), None, None);
    assert_eq!(
      head.description,
      "Swap old pool is a pool contract of Swap on Stellar, replaced by a newer one. It was called 3 times in 7 days, the most with <b>exit</b>, and is in use since Feb 2024."
    );
  }

  #[test]
  fn a_contract_without_calls_is_told_only_when_it_has_a_name() {
    let path = format!("/contract/{UNKNOWN}");
    let unused = used(0, "", None);
    let general = page(&path, None, None);
    assert!(general.0.description.starts_with("A contract on Stellar: "));
    assert_eq!(page(&path, Some(unused.clone()), None), general);

    let (list, mut numbers) = (list(), numbers());
    numbers.uses.insert(ROUTER.to_owned(), unused);
    let known = Known {
      list: &list,
      numbers: &numbers,
      used: None,
      fact: None,
    };
    let path = format!("/contract/{ROUTER}");
    let (head, _) = Page::new(&asked(&path, &list), &known).write();
    assert_eq!(
      head.description,
      "Swap router is a router contract of Swap on Stellar. No transaction has called it directly so far."
    );
  }

  #[test]
  fn a_warning_stands_alone_in_the_sentence() {
    // whatever else there is to warn about
    let website = Some("bad.example".to_owned());
    let account = Fact::Account {
      xlm: 5_000_000_000,
      tokens: 3,
      website: website.clone(),
    };
    let token = Fact::Token {
      holders: 90_000,
      supply: 1 << 60,
      website,
    };
    let reported = "Took money for a room that does not exist.";
    for (path, fact, title, says) in [
      (
        format!("/account/{SCAM}"),
        Some(&account),
        "Reported: account GABQ4G...GVROAT - Soroscan",
        format!("This address was reported: {reported}"),
      ),
      (
        format!("/asset/FREE-{SCAM}"),
        Some(&token),
        "Reported: FREE by GABQ4G...GVROAT - Soroscan",
        format!("The issuer of this token was reported: {reported}"),
      ),
      (
        format!("/asset/FREE-{OLD_DESK}"),
        Some(&token),
        "Do not use: FREE by Old desk - Soroscan",
        "Do not use this token. Its own project warns about it.".to_owned(),
      ),
      (
        format!("/contract/{UNSAFE}"),
        None,
        "Do not use: Swap old controller contract CDR656...WTQD4A - Soroscan",
        "Do not use this contract. Its own project warns about it.".to_owned(),
      ),
    ] {
      let (head, markup) = page(&path, None, fact);
      assert_eq!((head.title.as_str(), &head.description), (title, &says));
      let title = title.strip_suffix(" - Soroscan").unwrap();
      assert!(read(&markup).contains(&format!("{title}\n{says}\n")));
    }
  }

  #[test]
  fn a_reported_website_takes_the_place_of_numbers() {
    let cases = cases();
    let [of_account, of_token, in_memo] = [0, 1, 2].map(|number| &cases["websiteNotices"][number]);
    let named = |notice: &Value| notice["text"].as_str().map(str::to_owned);
    let account = Fact::Account {
      xlm: 5_000_000_000,
      tokens: 3,
      website: named(of_account),
    };
    let token = Fact::Token {
      holders: 90_000,
      supply: 1 << 60,
      website: named(of_token),
    };
    let transaction = Fact::Transaction {
      did: vec![Piece::Text("paid".to_owned())],
      succeeded: false,
      ledger: 60_123_456,
      closed_at: at("2026-12-28T02:45:10Z"),
      memo: named(in_memo),
    };
    for (path, fact, notice, title) in [
      (
        format!("/account/{EXCHANGE}"),
        account,
        of_account,
        "Example Exchange account GASTAO...XXUDB4",
      ),
      (
        format!("/asset/FUND-{NOBODY}"),
        token,
        of_token,
        "FUND by GADQOB...DQOZPI",
      ),
      (
        format!("/tx/{HASH}"),
        transaction,
        in_memo,
        "Transaction a2b4c6...e0a2b4",
      ),
    ] {
      let (head, markup) = page(&path, None, Some(&fact));
      assert_eq!(head.description, notice["says"]);
      // the same as before anybody asked for the website
      assert_eq!(head.title, format!("{title} - Soroscan"));
      assert_eq!(head.title, page(&path, None, None).0.title);
      assert!(read(&markup).contains(&format!("{title}\nThe website ")));
      // what it did is still there, and that it came to nothing
      let is_transaction = matches!(fact, Fact::Transaction { .. });
      let end = "\nPaid. The transaction failed on Dec 28, 2026, 02:45 UTC.\n";
      assert_eq!(read(&markup).contains(end), is_transaction);
    }
  }

  #[test]
  fn an_account_tells_what_it_holds() {
    for (path, xlm, tokens, says) in [
      (
        NOBODY,
        12_345_678,
        0,
        "This account on Stellar holds 1.23 XLM.",
      ),
      (
        NOBODY,
        5_000_000_000_000_000,
        1,
        "This account on Stellar holds 500 million XLM and 1 other token.",
      ),
      (
        EXCHANGE,
        0,
        1200,
        "Example Exchange is an exchange account on Stellar. It holds 0 XLM and 1,200 other tokens.",
      ),
    ] {
      let fact = Fact::Account {
        xlm,
        tokens,
        website: Some("good.example".to_owned()),
      };
      let (head, _) = page(&format!("/account/{path}"), None, Some(&fact));
      assert_eq!(head.description, says);
    }
    let (_, markup) = page(&format!("/account/{EXCHANGE}"), None, None);
    assert!(read(&markup).contains("need a memo"));
    // it may have been closed, and then its past is still there
    let (head, _) = page(&format!("/account/{NOBODY}"), None, Some(&Fact::Missing));
    assert!(head.is_public);
  }

  #[test]
  fn a_token_tells_who_holds_it() {
    let path = "/asset/FUND-GBFFKYDLO2AYZF5CVW4MHTWZ4TX7UBIQDMTDCPCHKJOWQ436RGKJ7CTF";
    let fact = Fact::Token {
      holders: 1,
      supply: 2_865_000_000_000_000,
      website: Some("good.example".to_owned()),
    };
    let (head, markup) = page(path, None, Some(&fact));
    assert_eq!(
      head.description,
      "FUND on Stellar, issued by Big Bank. It has 1 holder and a supply of 286.5 million."
    );
    let text = read(&markup);
    assert!(text.contains("Issued by Big Bank, GBFFKYDLO2AYZF5C"));
    assert!(text.contains("Project: Big Bank"));
    let (head, _) = page(path, None, Some(&Fact::Missing));
    assert!(!head.is_public);
  }

  #[test]
  fn a_transaction_leads_to_everyone_in_it() {
    let token = |issuer: &str| Piece::Token {
      code: "FREE".to_owned(),
      issuer: Some(issuer.to_owned()),
      is_named: false,
    };
    let fact = Fact::Transaction {
      did: vec![
        Piece::Address(EXCHANGE.to_owned()),
        Piece::Text("sent".to_owned()),
        Piece::Text("5".to_owned()),
        token(SCAM),
        Piece::Text("to".to_owned()),
        Piece::Address("not an address <b>".to_owned()),
      ],
      succeeded: false,
      ledger: 60_123_456,
      closed_at: at("2026-12-28T02:45:10Z"),
      memo: Some("Thanks from good.example".to_owned()),
    };
    let (head, markup) = page(&format!("/tx/{HASH}"), None, Some(&fact));
    assert_eq!(
      head.description,
      "Example Exchange sent 5 FREE by reported address GABQ...ROAT to somebody. The transaction failed on Dec 28, 2026, 02:45 UTC."
    );
    // once, with its links
    assert_eq!(read(&markup).matches(&head.description).count(), 1);
    for link in [
      format!("/account/{EXCHANGE}"),
      format!("/asset/FREE-{SCAM}"),
      format!("/account/{SCAM}"),
      "/ledger/60123456".to_owned(),
    ] {
      assert!(markup.contains(&format!("<a href=\"{link}\">")), "{link}");
    }
    let (head, _) = page(&format!("/tx/{HASH}"), None, Some(&Fact::Missing));
    assert!(!head.is_public);
    let (head, _) = page(&format!("/tx/{HASH}"), None, Some(&Fact::TooOld));
    assert!(head.is_public);
  }

  #[test]
  fn a_ledger_tells_when_it_closed() {
    let fact = |failed| Fact::Ledger {
      succeeded: 200,
      failed,
      operations: 512,
      closed_at: at("2026-12-28T02:45:10Z"),
    };
    for (failed, says) in [
      (0, "It has 200 transactions and 512 operations."),
      (
        1000,
        "It has 1,200 transactions, of which 1,000 failed, and 512 operations.",
      ),
    ] {
      let (head, _) = page("/ledger/60123456", None, Some(&fact(failed)));
      let start = "Stellar ledger 60,123,456 closed on Dec 28, 2026, 02:45 UTC.";
      assert_eq!(head.description, format!("{start} {says}"));
    }
  }

  #[test]
  fn a_project_is_counted_completely_or_not_at_all() {
    let (head, markup) = page("/project/swap", None, None);
    let about = "People swap one token for another here, and pay a small part of it for that. Soroscan knows 3 of its contracts and 1 of its tokens on Stellar.";
    assert_eq!(
      head.description,
      format!("{about} The contracts were called 1,234,571 times in 7 days.")
    );
    let text = read(&markup);
    let order = [
      "www.swap.example\nCalls in 7 days\n1,234,571\nIn use since\nFeb 2024\nCounted up to\nDec 28, 2026, 00:00 UTC",
      "Swap router: 1,234,567 calls, the most with swap",
      "Swap old pool: 3 calls, the most with &lt;b&gt;exit&lt;/b&gt;",
      "do-not-use address Swap old controller: 1 call, the most with steal",
      "Tokens\nSWAP by Swap treasury",
      "Accounts\nSwap treasury\nreported address Swap desk",
    ];
    let places = order.map(|part| text.find(part));
    assert!(places.is_sorted() && places[0].is_some(), "{text}");

    let (list, mut numbers) = (list(), numbers());
    numbers.uses.remove(OLD_POOL);
    let known = Known {
      list: &list,
      numbers: &numbers,
      used: None,
      fact: None,
    };
    let (head, markup) = Page::new(&asked("/project/swap", &list), &known).write();
    assert_eq!(head.description, about);
    assert!(read(markup.as_str()).contains("\nSwap old pool\n"));
  }

  #[test]
  fn lists_lead_to_what_they_list() {
    let (head, markup) = page("/contracts", None, None);
    assert_eq!(
      head.description,
      "1,204 contracts on Stellar were called 86,020 times in 24 hours. See which are called the most, which are rising and which are new."
    );
    let text = read(&markup);
    assert!(text.contains("Counted up to Dec 28, 2026, 02:00 UTC."));
    assert!(text.contains("CBJF...P3RO: 80 calls, the most with &lt;script&gt;\u{fffd}\n"));
    assert!(text.contains("do-not-use address Swap old controller: 1 call\n"));

    assert!(markup.contains("<a href=\"/contracts/post-quantum\">"));

    let (head, markup) = page("/contracts/post-quantum", None, None);
    assert_eq!(
      head.description,
      "2 smart accounts on Stellar made 1,205 post-quantum signatures with ML-DSA, designed to resist quantum computers. See which, and the 1 contract that can check them."
    );
    let text = read(&markup);
    assert!(text.contains("CBJF...P3RO: 1,204 signatures, the last on Dec 27, 2026\n"));
    assert!(
      text
        .ends_with("do-not-use address Swap old controller: 1 signature, the last on Dec 26, 2026")
    );

    let (_, markup) = page("/projects", None, None);
    let places = ["swap", "big-bank", "cheap-loans"]
      .map(|id| markup.find(&format!("<a href=\"/project/{id}\">")).unwrap());
    assert!(places.is_sorted());
    let (_, markup) = page("/projects?tab=rwa", None, None);
    assert!(markup.contains("/project/big-bank") && !markup.contains("/project/swap"));

    let (_, markup) = page("/", None, None);
    for link in ["/project/swap", "/contracts", "/projects", "/asset/XLM"] {
      assert!(markup.contains(&format!("<a href=\"{link}\">")), "{link}");
    }
    let (_, markup) = page("/asset/FUND", None, None);
    assert!(read(&markup).contains("Those of known projects\nFUND by Big Bank"));
  }

  #[test]
  fn a_project_says_who_paid_for_it() {
    let (head, markup) = page("/project/new-library", None, None);
    assert!(head.description.ends_with("are not known yet."));
    assert!(markup.contains(
      r#"<li>Stellar Community Fund: <a href="https://fund.example/new-library"><bdi>Build Award, #44</bdi></a></li>"#
    ));
    let (_, markup) = page("/project/swap", None, None);
    assert!(!markup.contains("Community Fund"));
  }

  #[test]
  fn every_link_is_the_address_of_a_page() {
    let mut links = 0;
    for case in cases()["pages"].as_array().unwrap() {
      let path = case["path"].as_str().unwrap();
      let list = if path.contains("network=") {
        List::default()
      } else {
        list()
      };
      let known = Known {
        list: &list,
        numbers: &Numbers::default(),
        used: None,
        fact: None,
      };
      let (_, markup) = Page::new(&asked(path, &list), &known).write();
      for link in markup.as_str().split("<a href=\"").skip(1) {
        let (link, _) = link.split_once('"').unwrap();
        let is_outside = ["bank", "www.swap", "fund"]
          .iter()
          .any(|name| link.starts_with(&format!("https://{name}.example/")));
        if is_outside {
          continue;
        }
        let Asked { network, place, .. } = asked(link, &list);
        let origin = network.origin();
        let own = place.path().unwrap();
        assert!(
          [own.clone(), format!("{origin}{own}")].contains(&link.to_owned()),
          "{link}"
        );
        links += 1;
      }
      assert!(!markup.as_str().contains("javascript:"));
    }
    assert!(links > 200);
  }

  #[test]
  fn no_search_shows_what_testnet_will_forget() {
    let account = format!("/account/{EXCHANGE}");
    let hash = format!("/tx/{HASH}");
    let token = format!("/asset/FREE-{SCAM}");
    let contract = format!("/contract/{ROUTER}");
    for (path, is_lasting) in [
      (account.as_str(), false),
      (&hash, false),
      ("/ledger/5", false),
      ("/", true),
      (&token, true),
      (&contract, true),
    ] {
      for (network, is_public) in [("", true), ("testnet.", is_lasting), ("futurenet.", true)] {
        let url = format!("https://{network}soroscan.io{path}");
        let (head, _) = page(&url, None, None);
        assert_eq!(head.is_public, is_public, "{url}");
        assert_eq!(head.url, url, "the app knows its page by this");
      }
    }
  }

  #[test]
  fn another_network_has_neither_names_nor_lists() {
    let nothing = List::default();
    let known = Known {
      list: &nothing,
      numbers: &Numbers::default(),
      used: None,
      fact: None,
    };
    let path = format!("https://testnet.soroscan.io/account/{EXCHANGE}");
    let (head, markup) = Page::new(&asked(&path, &nothing), &known).write();
    assert_eq!(head.title, "Account GASTAO...XXUDB4 - Soroscan");
    assert!(!markup.as_str().contains("/projects"));
    // a link stays on the network that its page is about
    let path = format!("/account/{EXCHANGE}?network=testnet");
    let (_, markup) = Page::new(&asked(&path, &nothing), &known).write();
    assert!(
      markup
        .as_str()
        .contains("<a href=\"https://testnet.soroscan.io/\">")
    );
  }
}
