//! Markup, and the place it gets in the page of the site.
//!
//! Only what stands in this program becomes markup as it is. Every other text
//! is escaped on its way in, so it cannot end a tag, an attribute or the page.

/// Markup that is safe to send.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Markup(String);

impl Markup {
  pub fn raw(&mut self, markup: &'static str) -> &mut Self {
    self.0.push_str(markup);
    self
  }

  pub fn text(&mut self, text: &str) -> &mut Self {
    for letter in text.chars() {
      match letter {
        '&' => self.0.push_str("&amp;"),
        '<' => self.0.push_str("&lt;"),
        '>' => self.0.push_str("&gt;"),
        '"' => self.0.push_str("&quot;"),
        '\'' => self.0.push_str("&#39;"),
        letter => self.0.push(letter),
      }
    }
    self
  }

  pub fn add(&mut self, other: &Self) -> &mut Self {
    self.0.push_str(&other.0);
    self
  }

  /// A name keeps its own direction and cannot turn the text around it.
  pub fn link(&mut self, href: &str, text: &str) -> &mut Self {
    self.raw("<a href=\"").text(href).raw("\"><bdi>").text(text);
    self.raw("</bdi></a>")
  }

  pub fn as_str(&self) -> &str {
    &self.0
  }
}

/// What the site knows about a page from its address on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
  pub title: String,
  pub description: String,
  /// The address of the page; that of the start page where there is none.
  pub url: String,
  /// Whether a search may show it.
  pub is_public: bool,
  pub picture: String,
}

impl Head {
  fn markup(&self) -> Markup {
    let mut out = Markup::default();
    out.raw("<title>").text(&self.title).raw("</title>");
    let mut meta = |start: &'static str, content: &str| {
      out.raw("\n    <meta ").raw(start).raw(" content=\"");
      out.text(content).raw("\" />");
    };
    meta("name=\"description\"", &self.description);
    meta("property=\"og:title\"", &self.title);
    meta("property=\"og:description\"", &self.description);
    // the app leaves the head alone as long as it shows this address
    meta("data-page property=\"og:url\"", &self.url);
    meta("property=\"og:image\"", &self.picture);
    meta("name=\"twitter:title\"", &self.title);
    meta("name=\"twitter:description\"", &self.description);
    meta("name=\"twitter:image\"", &self.picture);
    if self.is_public {
      out.raw("\n    <link rel=\"canonical\" href=\"");
      out.text(&self.url).raw("\" />");
    } else {
      out.raw("\n    <meta name=\"robots\" content=\"noindex\" />");
    }
    out
  }
}

const HEAD_STARTS: &str = "<!-- page:";
const HEAD_ENDS: &str = "<!-- /page -->";
const ROOT: (&str, &str) = ("<div id=\"root\">", "</div>");

/// The page of the site with this head, and with the facts where the app will
/// be. None when a place for them is missing or there twice.
pub fn fill(page: &str, head: &Head, facts: &Markup) -> Option<String> {
  let (before, rest) = once(page, HEAD_STARTS)?;
  let (_, rest) = once(rest, HEAD_ENDS)?;
  let (between, after) = once(rest, &format!("{}{}", ROOT.0, ROOT.1))?;
  let head = head.markup();
  Some(
    [
      before,
      head.as_str(),
      between,
      ROOT.0,
      facts.as_str(),
      ROOT.1,
      after,
    ]
    .concat(),
  )
}

fn once<'a>(text: &'a str, mark: &str) -> Option<(&'a str, &'a str)> {
  text
    .split_once(mark)
    .filter(|(_, rest)| !rest.contains(mark))
}

#[cfg(test)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  const PAGE: &str = "<head><!-- page: texts --><title>Old</title><!-- /page --><script></script></head><body><div id=\"root\"></div></body>";

  fn head() -> Head {
    Head {
      title: "</title><script>".to_owned(),
      description: "\"quoted\" & 'more'".to_owned(),
      url: "https://soroscan.io/a?b=1&c=2".to_owned(),
      is_public: true,
      picture: "https://soroscan.io/og-image.png".to_owned(),
    }
  }

  #[test]
  fn keeps_everything_but_the_marked_part() {
    let mut facts = Markup::default();
    facts.raw("<p>").text("<b>").raw("</p>");
    let page = fill(PAGE, &head(), &facts).unwrap();
    assert!(page.starts_with("<head><title>&lt;/title&gt;&lt;script&gt;</title>"));
    assert!(page.contains(r#"content="&quot;quoted&quot; &amp; &#39;more&#39;""#));
    assert!(page.contains(r#"<link rel="canonical" href="https://soroscan.io/a?b=1&amp;c=2" />"#));
    assert!(
      page
        .ends_with(r#"<script></script></head><body><div id="root"><p>&lt;b&gt;</p></div></body>"#)
    );
    assert!(!page.contains("Old"));
    assert!(!page.contains("noindex"));
  }

  #[test]
  fn what_no_search_should_find_says_so() {
    let head = Head {
      is_public: false,
      ..head()
    };
    let page = fill(PAGE, &head, &Markup::default()).unwrap();
    assert!(page.contains(r#"<meta name="robots" content="noindex" />"#));
    assert!(!page.contains("canonical"));
  }

  #[test]
  fn a_page_without_its_marks_is_not_filled() {
    let facts = Markup::default();
    for page in [
      "",
      "<html></html>",
      &PAGE.replace("<!-- page:", "<!--"),
      &PAGE.replace("<!-- /page -->", ""),
      &PAGE.replace("id=\"root\"", "id=\"app\""),
      &format!("{PAGE}{PAGE}"),
      &PAGE.replace("<body>", "<body><div id=\"root\"></div>"),
    ] {
      assert_eq!(fill(page, &head(), &facts), None, "{page}");
    }
  }

  proptest! {
    #[test]
    fn no_text_becomes_markup(text in any::<String>()) {
      let mut out = Markup::default();
      out.text(&text);
      let is_markup = |letter| matches!(letter, '<' | '>' | '"' | '\'');
      prop_assert!(!out.as_str().contains(is_markup));
      let back = out.as_str()
        .replace("&lt;", "<").replace("&gt;", ">")
        .replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
      prop_assert_eq!(back, text);
    }
  }
}
