//! The addresses that a search should know, which are those with a name.

use super::address::{Network, Place, contract_key};
use super::html::Markup;
use super::list::List;

pub fn write(network: Network, list: &List) -> String {
  let mut places = vec![Place::Home];
  if network == Network::Mainnet {
    places.extend([
      Place::Contracts,
      Place::PostQuantum,
      Place::Projects(None),
      Place::Xlm,
    ]);
    let projects = list.projects.iter();
    places.extend(projects.map(|project| Place::Project(project.id.clone())));
    places.extend(
      list
        .names
        .keys()
        .map(|address| match contract_key(address) {
          Some(_) => Place::Contract(address.clone()),
          None => Place::Account(address.clone()),
        }),
    );
    let tokens = list.projects.iter().flat_map(|project| &project.tokens);
    places.extend(tokens.cloned().map(Place::Token));
  }
  let mut out = Markup::default();
  out.raw("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
  out.raw("<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n");
  for path in places.iter().filter_map(Place::path) {
    out.raw("<url><loc>").text(network.origin()).text(&path);
    out.raw("</loc></url>\n");
  }
  out.raw("</urlset>\n");
  out.as_str().to_owned()
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::examples::{asked, list};

  fn addresses(sitemap: &str) -> Vec<&str> {
    let parts = sitemap.split("<loc>").skip(1);
    parts
      .map(|part| part.split_once("</loc>").unwrap().0)
      .collect()
  }

  #[test]
  fn names_each_page_once_by_its_own_address() {
    let list = list();
    let sitemap = write(Network::Mainnet, &list);
    let mut found = addresses(&sitemap);
    assert_eq!(found.len(), 5 + 3 + 13 + 2);
    for address in &found {
      let page = asked(address, &list);
      let path = page.place.path().unwrap();
      assert_eq!(**address, format!("https://soroscan.io{path}"));
    }
    found.sort_unstable();
    found.dedup();
    assert_eq!(found.len(), 5 + 3 + 13 + 2);
    assert!(sitemap.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset "));
    assert!(sitemap.ends_with("</urlset>\n"));
  }

  #[test]
  fn other_networks_have_a_start_page_only() {
    let sitemap = write(Network::Testnet, &list());
    assert_eq!(addresses(&sitemap), ["https://testnet.soroscan.io/"]);
  }
}
