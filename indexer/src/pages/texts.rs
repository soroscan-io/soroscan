//! What a page is called outside of it: in a tab, a search, a shared link.
//!
//! The words are those of the app, and `page-texts.cases.json` holds both to
//! them. What has to be read first, such as a report, stands first.

use super::address::{Asked, Network, Place, Token};
use super::list::{Award, List, Mark, Name, Project, ReportedWebsite};
use super::words::{plain, short};

const OF_THE_SITE: &str = "Explore Stellar and Soroban on-chain: transactions, accounts, assets, smart contracts, and ledgers, on mainnet, testnet, and futurenet.";

const LONGEST_ABOUT: usize = 120;

/// Without the name of the site, which the title gets at its end.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Text {
  pub title: String,
  pub description: String,
}

/// Projects of one sort, which share a tab.
struct Group {
  tab: &'static str,
  /// Empty for the group of all, and for the one that takes what is left.
  kinds: &'static [&'static str],
  title: &'static str,
  description: &'static str,
}

const GROUPS: [Group; 8] = [
  Group {
    tab: "all",
    kinds: &[],
    title: "Projects on Stellar",
    description: "Who builds on Stellar, what they offer, which contracts, tokens and accounts are theirs, and how much they are used.",
  },
  Group {
    tab: "defi",
    kinds: &["defi"],
    title: "DeFi projects on Stellar",
    description: "Where people lend, borrow, swap and save on Stellar, with contracts in place of a bank, and how much each project is used.",
  },
  Group {
    tab: "stablecoins",
    kinds: &["stablecoin"],
    title: "Stablecoins on Stellar",
    description: "Tokens on Stellar that follow the price of a currency, such as the US dollar, and who issues them.",
  },
  Group {
    tab: "payments",
    kinds: &["payments", "wallet", "exchange"],
    title: "Wallets, exchanges and payments on Stellar",
    description: "Where people hold money on Stellar, send it, and turn it into cash and back.",
  },
  Group {
    tab: "rwa",
    kinds: &["rwa"],
    title: "Real-world assets on Stellar",
    description: "Who brings shares of funds, bonds and other things from outside the network to Stellar, and the tokens that stand for them.",
  },
  Group {
    tab: "apps",
    kinds: &["app", "game"],
    title: "Apps and games on Stellar",
    description: "Games, and apps for work, learning, art and more, that people build on Stellar.",
  },
  Group {
    tab: "infrastructure",
    kinds: &["bridge", "oracle", "tool", "service", "foundation"],
    title: "Bridges, oracles and tools on Stellar",
    description: "What other projects on Stellar build on: ways to other networks, prices from outside, tools and services.",
  },
  Group {
    tab: "more",
    kinds: &[],
    title: "More projects on Stellar",
    description: "Everything else that people build on Stellar, with contracts, tokens and accounts.",
  },
];

/// Whether a tab shows a project. One of a kind that no tab names is in "more".
pub fn is_in(tab: &str, project: &Project) -> bool {
  let kind = project.kind.as_str();
  let own = GROUPS.iter().find(|group| group.kinds.contains(&kind));
  tab == "all" || tab == own.map_or("more", |group| group.tab)
}

/// The place that a page shows in the end: a tab without any project is not
/// there, and all of them stand in its place.
pub fn settled(place: Place, list: &List) -> Place {
  if let Place::Projects(Some(tab)) = place
    && !list.projects.iter().any(|project| is_in(tab, project))
  {
    return Place::Projects(None);
  }
  place
}

fn of_home(network: Network) -> Text {
  match network {
    Network::Mainnet => said(
      "Stellar block explorer with Soroban contracts",
      "Look up any transaction, account, token, smart contract or ledger on Stellar and Soroban, and see what is happening on the network now. Free and open source.",
    ),
    Network::Testnet => said(
      "Stellar testnet explorer",
      "Look up any transaction, account, token, smart contract or ledger on Stellar testnet, the network for trying things out. Free and open source.",
    ),
    Network::Futurenet => said(
      "Stellar futurenet explorer",
      "Look up any transaction, account, token, smart contract or ledger on Stellar futurenet, where new features run first. Free and open source.",
    ),
  }
}

pub fn text_of(Asked { network, place, .. }: &Asked, list: &List) -> Text {
  match place {
    Place::Home => of_home(*network),
    Place::Contracts => said(
      "Most used contracts on Stellar",
      "Which smart contracts on Stellar are called the most, which are rising and which are new, over 24 hours, 7 days, 30 days and a year.",
    ),
    Place::PostQuantum => said(
      "Post-quantum signatures on Stellar",
      "Which smart accounts on Stellar signed with ML-DSA, the post-quantum signature designed to resist quantum computers, and which contracts can check it.",
    ),
    Place::Projects(tab) => {
      let tab = tab.unwrap_or("all");
      let group = GROUPS.iter().find(|group| group.tab == tab);
      group.map_or_else(
        || of_the_site("Projects on Stellar"),
        |group| said(group.title, group.description),
      )
    }
    Place::Project(id) => match list.project(id) {
      Some(project) => Text {
        title: format!("{} on Stellar", project.name),
        description: how_it_stands(project),
      },
      None => of_the_site("Project"),
    },
    Place::Account(address) => of_address(address, "account", list),
    Place::Contract(address) => of_address(address, "contract", list),
    Place::Xlm => said(
      "XLM",
      "XLM, the coin of the Stellar network: its price, its supply, and what it is for, on Soroscan.",
    ),
    Place::Token(token) => of_token(token, list.mark(&token.issuer)),
    Place::TokensNamed(code) => said(
      &format!("Tokens named {code}"),
      &format!(
        "Every token on Stellar that is named {code}, who issued it, and how many accounts hold it."
      ),
    ),
    Place::Transaction(hash) => of_transaction(hash),
    Place::TransactionAt(position) => of_transaction(&position.to_string()),
    Place::Ledger(0) => of_the_site("Ledger 0"),
    Place::Ledger(sequence) => said(
      &format!("Ledger {sequence}"),
      &format!("Stellar ledger {sequence} on Soroscan: transactions, operations, and close time."),
    ),
    Place::Secret(secret) => of_the_site(&format!("That was a {secret}")),
    Place::Invalid(expected) => of_the_site(&format!("Not a valid {expected}")),
    Place::Unknown => of_the_site("Page not found"),
  }
}

fn of_transaction(id: &str) -> Text {
  said(
    &format!("Transaction {}", short(id, 6)),
    "A Stellar transaction on Soroscan: operations, Soroban contract events, and fees, decoded.",
  )
}

fn said(title: &str, description: &str) -> Text {
  Text {
    title: title.to_owned(),
    description: description.to_owned(),
  }
}

fn of_the_site(title: &str) -> Text {
  said(title, OF_THE_SITE)
}

/// What stands before the name of an address or a token, if anybody warns.
pub fn warning_word(mark: Mark<'_>) -> Option<&'static str> {
  match mark {
    Mark {
      report: Some(_), ..
    } => Some("Reported"),
    Mark { name, .. } => name.filter(|name| name.is_unsafe).map(|_| "Do not use"),
  }
}

/// What to say about an address, or a token of one, before all else.
pub fn warning(thing: &str, mark: Mark<'_>) -> Option<String> {
  warning_word(mark).map(|_| match mark.report {
    Some(note) if thing == "token" => format!("The issuer of this token was reported: {note}"),
    Some(note) => format!("This address was reported: {note}"),
    None => format!("Do not use this {thing}. Its own project warns about it."),
  })
}

/// The same about a website, such as one "of this token".
pub fn website_warning(whose: &str, website: ReportedWebsite<'_>) -> String {
  let ReportedWebsite { domain, note } = website;
  format!("The website {whose}, {domain}, was reported: {note}")
}

fn warned(mark: Mark<'_>, title: String) -> String {
  match warning_word(mark) {
    Some(warning) => format!("{warning}: {title}"),
    None => title,
  }
}

fn of_address(address: &str, thing: &str, list: &List) -> Text {
  let mark = list.mark(address);
  let id = short(address, 6);
  let what = match mark.name {
    Some(name) => format!("{} {thing} {id}", name.name),
    None if mark.report.is_some() => format!("{thing} {id}"),
    None if thing == "account" => format!("Account {id}"),
    None => format!("Contract {id}"),
  };
  let is_account = thing == "account";
  let description = warning(thing, mark).unwrap_or_else(|| match mark.name {
    Some(name) => {
      let shows = if is_account {
        "See its balances, transactions, and Soroban activity on Soroscan."
      } else {
        "See whether its code can change, what it holds, and how much it is used, on Soroscan."
      };
      format!("{} {shows}", who_it_is(name, thing, list))
    }
    None if is_account => {
      "A Stellar account on Soroscan: balances, transactions, and Soroban activity.".to_owned()
    }
    None => {
      "A contract on Stellar: whether its code can change, who is behind it, what it holds, and how much it is used, on Soroscan.".to_owned()
    }
  });
  Text {
    title: warned(mark, what),
    description,
  }
}

/// Said of an address after what it is, for which its project has another one.
pub const REPLACED: &str = ", replaced by a newer one";

/// Whose an address is, and what it is there for.
pub fn who_it_is(name: &Name, thing: &str, list: &List) -> String {
  let Name {
    name: known,
    kind,
    is_old,
    ..
  } = name;
  let article = if kind.starts_with(['a', 'e', 'i', 'o', 'u']) {
    "an"
  } else {
    "a"
  };
  let owner = list
    .project_of(name)
    .filter(|project| project.name != *known)
    .map(|project| format!(" of {}", project.name))
    .unwrap_or_default();
  let replaced = if *is_old { REPLACED } else { "" };
  format!("{known} is {article} {kind} {thing}{owner} on Stellar{replaced}.")
}

/// What an award is called by those who gave it.
pub fn award_word(award: &Award) -> &'static str {
  match award.program.as_str() {
    "scf-build" => "Build Award",
    "scf-legacy" => "Legacy Award",
    "scf-liquidity" => "Liquidity Award",
    "scf-public-goods" => "Public Goods Award",
    _ => "Award",
  }
}

// there can be more of them than the list names
fn what_is_known(project: &Project) -> String {
  let contracts = project.contracts().count();
  let mut known: Vec<String> = [(contracts, "contracts"), (project.tokens.len(), "tokens")]
    .into_iter()
    .filter(|(number, _)| *number > 0)
    .map(|(number, what)| format!("{number} of its {what}"))
    .collect();
  if known.is_empty() {
    known.push(format!("{} of its accounts", project.addresses.len()));
  }
  known.join(" and ")
}

fn how_it_stands(project: &Project) -> String {
  let about = plain(&project.about, LONGEST_ABOUT);
  if project.is_gone {
    format!("{about} It is no longer online.")
  } else if project.addresses.is_empty() {
    format!("{about} Its contracts and accounts on Stellar are not known yet.")
  } else {
    let known = what_is_known(project);
    format!("{about} Soroscan knows {known} on Stellar.")
  }
}

// anybody can take the name of a token, so its issuer is always named too
fn of_token(token: &Token, mark: Mark<'_>) -> Text {
  let Token { code, issuer } = token;
  let by = |visible| {
    mark
      .name
      .map_or_else(|| short(issuer, visible), |name| name.name.clone())
  };
  let in_general = || {
    format!(
      "{code} on Stellar, issued by {}: price, holders, and supply, on Soroscan.",
      by(4)
    )
  };
  Text {
    title: warned(mark, format!("{code} by {}", by(6))),
    description: warning("token", mark).unwrap_or_else(in_general),
  }
}
