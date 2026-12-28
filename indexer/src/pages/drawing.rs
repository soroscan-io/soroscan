//! Draws what a `Card` says: 1200 x 630 pixels, as the programs that show
//! links want it. Nothing on it is smaller than what can still be read when it
//! is shown a quarter as large.

use tiny_skia::{
  Color, FillRule, FilterQuality, LineCap, LineJoin, Mask, Paint, Path, PathBuilder, Pattern,
  Pixmap, Rect, Shader, SpreadMode, Stroke, Transform,
};

use super::card::{Card, Identifier};
use super::face::{Face, Rgb, Squares};
use super::letters::{Letters, Room};

const WIDTH: f32 = 1200.0;
const MARGIN: f32 = 64.0;
const INNER: f32 = WIDTH - 2.0 * MARGIN;

const GROUND: Rgb = [0x13, 0x13, 0x16];
const TEXT: Rgb = [0xe4, 0xe4, 0xe7];
const QUIET: Rgb = [0xa5, 0xa5, 0xaf];
const RED: Rgb = [0xff, 0x7b, 0x7e];
const GOLD: Rgb = [0xf5, 0xc8, 0x4c];
const LINK: Rgb = [0x6c, 0xb0, 0xff];
const LINE: Rgb = [0x2c, 0x2c, 0x32];
const WARNING: Rgb = [0x2b, 0x1d, 0x20];
const WHITE: Rgb = [0xff; 3];
const BLACK: Rgb = [0; 3];

const FACE: f32 = 176.0;
const BESIDE: f32 = MARGIN + FACE + 44.0;
const SMALL: f32 = 40.0;
const NAME: [Room; 5] = [(84.0, 1), (76.0, 1), (68.0, 1), (60.0, 1), (52.0, 2)];
const KIND: [Room; 2] = [(SMALL, 1), (36.0, 1)];
const APART: f32 = 28.0;

// what is below the head stands between two lines, or in a box
const TOP: f32 = 290.0;
const BOTTOM: f32 = 506.0;
const MIDDLE: f32 = 398.0;
const COLUMN: f32 = (INNER - 32.0) / 2.0;
const SAYS: [Room; 3] = [(60.0, 2), (52.0, 3), (46.0, 3)];
const REASON: [Room; 3] = [(46.0, 2), (42.0, 3), (36.0, 4)];
const NUMBERS: [f32; 6] = [84.0, 76.0, 68.0, 64.0, 60.0, 52.0];

// the logo of XLM, on a ground of 32 x 32
const XLM: &str = "M 23.13 9.29 L 20.73 10.52 L 9.13 16.42 C 8.8 13.83 9.95 11.28 12.11 9.81 C 14.27 8.35 17.07 8.23 19.35 9.5 L 20.72 8.8 L 20.93 8.69 C 18.27 6.76 14.73 6.55 11.86 8.16 C 8.99 9.76 7.31 12.89 7.56 16.16 C 7.6 16.78 7.28 17.37 6.72 17.65 L 6 18.02 L 6 19.74 L 8.13 18.66 L 8.82 18.3 L 9.5 17.95 L 21.73 11.72 L 23.11 11.03 L 25.95 9.58 L 25.95 7.86 Z M 25.95 11.3 L 10.2 19.32 L 8.83 20.02 L 6 21.46 L 6 23.19 L 8.81 21.76 L 11.21 20.53 L 22.82 14.62 C 23.16 17.21 22.01 19.77 19.84 21.24 C 17.68 22.71 14.87 22.83 12.59 21.55 L 12.5 21.59 L 11.01 22.35 C 13.68 24.28 17.22 24.49 20.09 22.89 C 22.96 21.28 24.64 18.16 24.39 14.88 C 24.34 14.26 24.67 13.67 25.22 13.39 L 25.95 13.02 Z";
// the mark of the site, on a ground of 48 x 48
const BRACKETS: &str = "M 17 12 L 5 24 L 17 36 M 31 12 L 43 24 L 31 36";
const STAR: &str =
  "M 24 15 L 26.6 21.4 L 33 24 L 26.6 26.6 L 24 33 L 21.4 26.6 L 15 24 L 21.4 21.4 Z";
// a sign of danger, on a ground of 24 x 24
const DANGER: &str = "M 12 4 L 21 20 L 3 20 Z M 12 9 L 12 13 M 12 17 L 12.01 17";

/// The picture as PNG, with the logo of what it is about, and that of whose it
/// is. The face stays where the first one is no picture.
pub fn draw(card: &Card, logo: Option<&[u8]>, of_owner: Option<&[u8]>) -> Option<Vec<u8>> {
  let logo = logo.and_then(read_logo);
  let of_owner = of_owner.and_then(read_logo);
  let mut canvas = Canvas::new()?;
  canvas.backdrop(&card.behind);
  canvas.head(card, logo.as_ref(), of_owner.as_ref());
  match (card.warning, &card.says) {
    (Some(warning), says) => canvas.warning(warning, says.as_deref().unwrap_or_default()),
    (None, Some(says)) => canvas.says(says),
    (None, None) => canvas.numbers(&card.numbers),
  }
  canvas.brand();
  canvas.pixels.encode_png().ok()
}

const LARGEST_LOGO: u32 = 1024;

// every png says how large it is at the same place, which is read before any
// room is made for it
fn read_logo(png: &[u8]) -> Option<Pixmap> {
  let side = |from: usize| {
    let bytes = png.get(from..)?.first_chunk()?;
    Some(u32::from_be_bytes(*bytes))
  };
  let is_small = |side: u32| (1..=LARGEST_LOGO).contains(&side);
  let is_logo = is_small(side(16)?) && is_small(side(20)?);
  is_logo.then(|| Pixmap::decode_png(png).ok())?
}

// a drawing that is written with M, L, C and Z
fn drawing(steps: &str, x: f32, y: f32, scale: f32) -> Option<Path> {
  let mut path = PathBuilder::new();
  let mut words = steps.split(' ');
  while let Some(step) = words.next() {
    let mut next = || words.next()?.parse::<f32>().ok();
    match step {
      "M" => path.move_to(next()?, next()?),
      "L" => path.line_to(next()?, next()?),
      "C" => path.cubic_to(next()?, next()?, next()?, next()?, next()?, next()?),
      _ => path.close(),
    }
  }
  let place = Transform::from_scale(scale, scale).post_translate(x, y);
  path.finish()?.transform(place)
}

fn rounded(x: f32, y: f32, width: f32, height: f32, radius: f32) -> Option<Path> {
  let bend = radius * 0.4477; // makes a quarter of a circle out of a curve
  let (right, bottom) = (x + width, y + height);
  let mut path = PathBuilder::new();
  path.move_to(x + radius, y);
  path.line_to(right - radius, y);
  path.cubic_to(right - bend, y, right, y + bend, right, y + radius);
  path.line_to(right, bottom - radius);
  path.cubic_to(
    right,
    bottom - bend,
    right - bend,
    bottom,
    right - radius,
    bottom,
  );
  path.line_to(x + radius, bottom);
  path.cubic_to(x + bend, bottom, x, bottom - bend, x, bottom - radius);
  path.line_to(x, y + radius);
  path.cubic_to(x, y + bend, x + bend, y, x + radius, y);
  path.close();
  path.finish()
}

fn circle(x: f32, y: f32, size: f32) -> Option<Path> {
  let half = size / 2.0;
  PathBuilder::from_circle(x + half, y + half, half)
}

fn squares(rows: &Squares, x: f32, y: f32, size: f32) -> Option<Path> {
  let cell = size / 7.0;
  let mut path = PathBuilder::new();
  let mut top = y;
  for row in rows {
    let mut left = x;
    for is_filled in row {
      if *is_filled {
        path.push_rect(Rect::from_xywh(left, top, cell, cell)?);
      }
      left += cell;
    }
    top += cell;
  }
  path.finish()
}

// lets a tenth of what is drawn through, and less of it to the left and below
fn faint() -> Option<Mask> {
  let mut mask = Mask::new(1200, 630)?;
  let (rows, _) = mask.data_mut().as_chunks_mut::<1200>();
  for (y, row) in rows.iter_mut().enumerate() {
    let down = 384_usize.saturating_sub(y).min(192);
    for (x, shown) in row.iter_mut().enumerate() {
      let across = x.saturating_sub(784).min(320);
      let part = across.saturating_mul(down).saturating_mul(26) / (320 * 192);
      *shown = u8::try_from(part).unwrap_or(0);
    }
  }
  Some(mask)
}

struct Canvas {
  pixels: Pixmap,
  /// How much of what is drawn can be seen, if that is not all of it.
  mask: Option<Mask>,
  text: Letters,
  name: Letters,
  strong: Letters,
  exact: Letters,
  figures: Letters,
}

impl Canvas {
  fn new() -> Option<Self> {
    let mut pixels = Pixmap::new(1200, 630)?;
    let [red, green, blue] = GROUND;
    pixels.fill(Color::from_rgba8(red, green, blue, 255));
    Some(Self {
      pixels,
      mask: None,
      text: Letters::new(400.0, 0.0)?,
      name: Letters::new(500.0, -0.025)?,
      strong: Letters::new(600.0, -0.02)?,
      exact: Letters::mono(400.0)?,
      figures: Letters::mono(700.0)?,
    })
  }

  // without a path there is nothing to draw, such as for an empty text
  fn paint(&mut self, path: Option<Path>, shader: Shader<'_>) {
    let Some(path) = path else {
      return;
    };
    let paint = Paint {
      shader,
      ..Paint::default()
    };
    let (rule, place) = (FillRule::Winding, Transform::identity());
    let mask = self.mask.as_ref();
    self.pixels.fill_path(&path, &paint, rule, place, mask);
  }

  fn fill(&mut self, path: Option<Path>, [red, green, blue]: Rgb) {
    let color = Color::from_rgba8(red, green, blue, 255);
    self.paint(path, Shader::SolidColor(color));
  }

  fn stroke(&mut self, path: Option<Path>, color: Rgb, width: f32) {
    let stroke = Stroke {
      width,
      line_cap: LineCap::Round,
      line_join: LineJoin::Round,
      ..Stroke::default()
    };
    self.fill(path.and_then(|path| path.stroke(&stroke, 1.0)), color);
  }

  fn face(&mut self, face: &Face, x: f32, y: f32, size: f32) {
    match face {
      Face::Squares { color, rows } => self.fill(squares(rows, x, y, size), *color),
      Face::Letter { letter, color } => {
        self.fill(circle(x, y, size), *color);
        let (text, large) = (letter.to_string(), size / 2.0);
        let left = x + (size - self.strong.width(&text, large)) / 2.0;
        let line = y + (size + self.strong.height(large)) / 2.0;
        self.fill(self.strong.outline(&text, large, left, line), WHITE);
      }
      Face::Xlm => {
        self.fill(circle(x, y, size), BLACK);
        self.fill(drawing(XLM, x, y, size / 32.0), WHITE);
      }
    }
  }

  fn logo(&mut self, logo: &Pixmap, x: f32, y: f32, size: f32, is_round: bool) {
    let scale = |pixels: u32| size / u16::try_from(pixels).map_or(size, f32::from);
    let place = Transform::from_scale(scale(logo.width()), scale(logo.height()));
    let shader = Pattern::new(
      logo.as_ref(),
      SpreadMode::Pad,
      FilterQuality::Bicubic,
      1.0,
      place.post_translate(x, y),
    );
    let shape = if is_round {
      circle(x, y, size)
    } else {
      rounded(x, y, size, size, size * 0.22)
    };
    self.paint(shape, shader);
  }

  // behind the end of the name
  fn backdrop(&mut self, face: &Face) {
    self.mask = faint();
    self.face(face, 784.0, -24.0, 392.0);
    self.mask = None;
  }

  // the picture of what it is about, with a red line around it as a warning
  fn picture(&mut self, card: &Card, logo: Option<&Pixmap>) {
    let is_square = match (logo, &card.face) {
      (Some(logo), _) => {
        self.logo(logo, MARGIN, MARGIN, FACE, card.is_round);
        !card.is_round
      }
      (None, face @ Face::Squares { color, .. }) => {
        let [red, green, blue] = *color;
        let tint = Shader::SolidColor(Color::from_rgba8(red, green, blue, 38));
        self.paint(rounded(MARGIN, MARGIN, FACE, FACE, 30.0), tint);
        self.face(face, MARGIN + 32.0, MARGIN + 32.0, FACE - 64.0);
        true
      }
      (None, face @ (Face::Letter { .. } | Face::Xlm)) => {
        self.face(face, MARGIN, MARGIN, FACE);
        false
      }
    };
    if card.warning.is_some() {
      let (edge, size) = (MARGIN - 10.0, FACE + 20.0);
      let around = if is_square {
        rounded(edge, edge, size, size, 40.0)
      } else {
        circle(edge, edge, size)
      };
      self.stroke(around, RED, 6.0);
    }
  }

  // the picture, and beside it the same lines as on the page
  fn head(&mut self, card: &Card, logo: Option<&Pixmap>, of_owner: Option<&Pixmap>) {
    self.picture(card, logo);
    let width = WIDTH - MARGIN - BESIDE;
    let (size, name) = self.name.fit(&card.name, width, &NAME);
    let (small, large) = (self.text.height(SMALL), self.name.height(size));
    let step = size * 1.08;
    let steps: f32 = name.iter().skip(1).map(|_| step).sum();
    let has_facts = !card.kind.is_empty() || card.owner.is_some();
    let apart = if name.len() > 1 { 22.0 } else { APART };
    let below = [has_facts, card.identifier.is_some()];
    let below: f32 = below
      .iter()
      .filter(|is_there| **is_there)
      .map(|_| apart + small)
      .sum();
    let mut line = MARGIN + (FACE - (large + steps + below)) / 2.0 + large - step;
    for text in &name {
      line += step;
      self.fill(self.name.outline(text, size, BESIDE, line), TEXT);
    }
    if has_facts {
      line += apart + small;
      self.facts(card, of_owner, line);
    }
    if let Some(identifier) = &card.identifier {
      line += apart + small;
      self.identifier(identifier, line);
    }
  }

  // what it is and whose. Where there is no room for both, what it is goes first
  fn facts(&mut self, card: &Card, logo: Option<&Pixmap>, line: f32) {
    let width = WIDTH - MARGIN - BESIDE;
    let picture = logo.map_or(0.0, |_| SMALL + 12.0);
    let needs = |size: f32, name: &str| {
      let kind = self.text.width(&card.kind, size);
      let between = if card.kind.is_empty() { 0.0 } else { APART };
      (
        kind + between,
        kind + between + picture + self.text.width(name, size),
      )
    };
    let owner = card.owner.as_ref().map(|owner| owner.name.as_str());
    let beside = owner.and_then(|name| {
      let mut sizes = KIND.iter().map(|(size, _)| *size);
      let size = sizes.find(|size| needs(*size, name).1 <= width)?;
      Some((name, size, BESIDE + needs(size, name).0))
    });
    if let Some((name, size, mut x)) = beside {
      self.fill(self.text.outline(&card.kind, size, BESIDE, line), QUIET);
      if let Some(logo) = logo {
        let top = line - (self.text.height(size) + SMALL) / 2.0;
        self.logo(logo, x, top, SMALL, false);
        x += picture;
      }
      self.fill(self.text.outline(name, size, x, line), LINK);
      return;
    }
    let (only, color) = match owner {
      Some(name) if card.kind.is_empty() => (name, LINK),
      _ => (card.kind.as_str(), QUIET),
    };
    let (size, only) = self.text.fit(only, width, &KIND);
    for text in &only {
      self.fill(self.text.outline(text, size, BESIDE, line), color);
    }
  }

  fn identifier(&mut self, identifier: &Identifier, line: f32) {
    let mut x = BESIDE;
    if !identifier.before.is_empty() {
      let before = self.text.outline(identifier.before, SMALL, x, line);
      self.fill(before, QUIET);
      x += self.text.width(identifier.before, SMALL) + 14.0;
    }
    let text = self.exact.outline(&identifier.short, SMALL, x, line);
    self.fill(text, if identifier.is_link { LINK } else { QUIET });
  }

  // the two lines around what is most important
  fn lines(&mut self) {
    for y in [TOP, BOTTOM] {
      let line = Rect::from_xywh(MARGIN, y - 1.0, INNER, 2.0);
      self.fill(line.map(PathBuilder::from_rect), LINE);
    }
  }

  // why to stay away, in a box as on the page
  fn warning(&mut self, warning: &str, reason: &str) {
    let (top, height) = (TOP - 20.0, BOTTOM - TOP + 24.0);
    let ground = rounded(MARGIN, top, INNER, height, 28.0);
    self.fill(ground, WARNING);
    let (x, width) = (MARGIN + 36.0, INNER - 72.0);
    let (size, lines) = self.text.fit(reason, width, &REASON);
    let step = size * 1.24;
    let steps: f32 = lines.iter().skip(1).map(|_| step).sum();
    let (word, first) = (self.strong.height(44.0), self.text.height(size));
    let mut line = top + (height - (word + APART + first + steps)) / 2.0 + word;
    self.stroke(drawing(DANGER, x - 6.0, line - 39.0, 2.0), RED, 4.4);
    self.fill(self.strong.outline(warning, 44.0, x + 56.0, line), RED);
    line += APART + first;
    for text in &lines {
      self.fill(self.text.outline(text, size, x, line), TEXT);
      line += step;
    }
  }

  fn says(&mut self, text: &str) {
    self.lines();
    let (size, lines) = self.text.fit(text, INNER, &SAYS);
    let step = size * 1.28;
    let steps: f32 = lines.iter().skip(1).map(|_| step).sum();
    let height = self.text.height(size);
    let mut line = MIDDLE - (height + steps) / 2.0 + height;
    for text in &lines {
      self.fill(self.text.outline(text, size, MARGIN, line), TEXT);
      line += step;
    }
  }

  // beside each other, all as large as there is room for the longest one
  fn numbers(&mut self, numbers: &[(String, String)]) {
    if numbers.is_empty() {
      return;
    }
    self.lines();
    let has_room = |number: &str, size: f32| self.figures.width(number, size) <= COLUMN;
    let fits_all = |size: &f32| numbers.iter().all(|(number, _)| has_room(number, *size));
    let size = NUMBERS.into_iter().find(fits_all).unwrap_or(SMALL);
    let (small, large) = (self.text.height(SMALL), self.figures.height(size));
    let top = MIDDLE - (small + APART + large) / 2.0;
    let mut x = MARGIN;
    for (number, of) in numbers {
      // half a number would be a wrong one
      if self.figures.width(number, size) > COLUMN {
        continue;
      }
      let (_, label) = self.text.fit(of, COLUMN, &[(SMALL, 1)]);
      for text in &label {
        self.fill(self.text.outline(text, SMALL, x, top + small), QUIET);
      }
      let line = top + small + APART + large;
      self.fill(self.figures.outline(number, size, x, line), TEXT);
      x += COLUMN + 32.0;
    }
  }

  fn brand(&mut self) {
    let (y, size) = (534.0, 44.0);
    let scale = size / 48.0;
    self.stroke(drawing(BRACKETS, MARGIN, y, scale), TEXT, 7.0 * scale);
    self.fill(drawing(STAR, MARGIN, y, scale), GOLD);
    let text = self
      .strong
      .outline("soroscan", 40.0, MARGIN + size * 1.45, y + 33.0);
    self.fill(text, TEXT);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::card::Owner;
  use tiny_skia::PremultipliedColorU8;

  // nothing stands behind the name, so all of the ground can be seen
  fn card(text: &str) -> Card {
    Card {
      face: Face::Xlm,
      logo: None,
      is_round: false,
      behind: Face::Squares {
        color: GOLD,
        rows: [[false; 7]; 7],
      },
      warning: None,
      name: text.to_owned(),
      kind: text.to_owned(),
      owner: Some(Owner {
        name: text.to_owned(),
        logo: None,
      }),
      identifier: Some(Identifier {
        before: "Issued by",
        short: "GA5ZSE...K4KZVN".to_owned(),
        is_link: true,
      }),
      says: None,
      numbers: vec![(text.to_owned(), text.to_owned()); 2],
    }
  }

  fn picture(card: &Card, logo: Option<&[u8]>) -> Pixmap {
    let picture = Pixmap::decode_png(&draw(card, logo, None).unwrap()).unwrap();
    assert_eq!((picture.width(), picture.height()), (1200, 630));
    picture
  }

  fn is_ground(pixel: PremultipliedColorU8) -> bool {
    [pixel.red(), pixel.green(), pixel.blue()] == GROUND
  }

  // around everything, above the numbers or the sentence, and above the mark
  fn is_free(x: usize, y: usize) -> bool {
    let is_between = (262..268).contains(&y) || (512..530).contains(&y);
    is_between || !(48..1152).contains(&x) || !(44..590).contains(&y)
  }

  #[test]
  fn no_text_leaves_its_place() {
    let long = "W".repeat(400);
    let many = "many words of a sentence that never ends ".repeat(20);
    for text in [
      "",
      " ",
      "Agjpqy",
      &long,
      &many,
      "\u{202e}\u{0}\n\u{1f600} \u{4e2d}\u{30a}",
    ] {
      let mut warned = card(text);
      warned.warning = Some("Do not use");
      warned.says = Some(text.to_owned());
      let told = Card {
        warning: None,
        ..warned.clone()
      };
      for card in [card(text), warned, told] {
        let picture = picture(&card, None);
        let (rows, _) = picture.pixels().as_chunks::<1200>();
        for (y, row) in rows.iter().enumerate() {
          let mut drawn = row
            .iter()
            .enumerate()
            .filter(|(_, pixel)| !is_ground(**pixel));
          let outside = drawn.find(|(x, _)| is_free(*x, y));
          assert!(outside.is_none(), "{text:.20}: {outside:?} in row {y}");
        }
      }
    }
  }

  #[test]
  fn there_is_room_to_say_that_an_address_was_replaced() {
    let letters = Letters::new(400.0, 0.0).unwrap();
    for kind in ["Pool", "Protocol", "Governance"] {
      let text = format!("{kind} contract, replaced by a newer one");
      let (_, lines) = letters.fit(&text, WIDTH - MARGIN - BESIDE, &KIND);
      assert_eq!(lines, [text]);
    }
  }

  // the first and last row and column where two pictures are different
  fn changed(one: &Card, other: &Card) -> [usize; 4] {
    let [one, other] = [one, other].map(|card| picture(card, None));
    let pairs = one.pixels().iter().zip(other.pixels()).enumerate();
    let places = pairs.filter(|(_, (one, other))| one != other);
    places.fold(
      [630, 0, 1200, 0],
      |[top, bottom, left, right], (place, _)| {
        let (x, y) = (place % 1200, place / 1200);
        [top.min(y), bottom.max(y), left.min(x), right.max(x)]
      },
    )
  }

  #[test]
  fn a_long_sentence_stays_in_its_box_or_between_the_lines() {
    let many = "many words of a sentence that never ends ".repeat(20);
    for (warning, rows, columns) in [
      (Some("Do not use"), 276..505, 96..1104),
      (None, 300..497, 62..1138),
    ] {
      let long = Card {
        warning,
        says: Some(many.clone()),
        ..card("Name")
      };
      let none = Card {
        says: Some(String::new()),
        ..long.clone()
      };
      let [top, bottom, left, right] = changed(&long, &none);
      assert!(
        rows.contains(&top) && rows.contains(&bottom),
        "{top} {bottom}"
      );
      assert!(
        columns.contains(&left) && columns.contains(&right),
        "{left} {right}"
      );
    }
  }

  #[test]
  fn whose_it_is_stands_beside_what_it_is_when_there_is_room() {
    let owned = Card {
      kind: "Exchange account".to_owned(),
      ..card("Kraken")
    };
    let nobodys = Card {
      owner: None,
      ..owned.clone()
    };
    let [_, _, left, _] = changed(&owned, &nobodys);
    let left = f32::from(u16::try_from(left).unwrap());
    let kind = Letters::new(400.0, 0.0).unwrap().width(&owned.kind, SMALL);
    assert!(left > BESIDE + kind + APART - 2.0, "{left}");
    let replaced = |card: &Card| Card {
      kind: "Governance contract, replaced by a newer one".to_owned(),
      ..card.clone()
    };
    assert_eq!(
      changed(&replaced(&owned), &replaced(&nobodys)),
      [630, 0, 1200, 0]
    );
  }

  #[test]
  fn a_number_is_whole_or_not_there() {
    let numbers = |number: &str| Card {
      numbers: vec![(number.to_owned(), "Holders".to_owned())],
      ..card("Name")
    };
    let nothing = numbers(&"9".repeat(40));
    let [_, _, _, right] = changed(&numbers("683,077,512,345"), &nothing);
    let right = f32::from(u16::try_from(right).unwrap());
    assert!(right <= MARGIN + COLUMN, "{right}");
    assert_eq!(
      changed(&numbers(&"8".repeat(40)), &nothing),
      [630, 0, 1200, 0]
    );
  }

  #[test]
  fn a_warning_shows_more_than_words() {
    let calm = picture(&card("Name"), None);
    let mut warned = card("Name");
    warned.warning = Some("Reported");
    let warned = picture(&warned, None);
    let reds = |picture: &Pixmap| {
      let is_red =
        |pixel: &&PremultipliedColorU8| [pixel.red(), pixel.green(), pixel.blue()] == RED;
      picture.pixels().iter().filter(is_red).count()
    };
    assert_eq!(reds(&calm), 0);
    assert!(reds(&warned) > 3000, "{}", reds(&warned));
  }

  fn png(width: u32, height: u32) -> Vec<u8> {
    let mut logo = Pixmap::new(width, height).unwrap();
    logo.fill(Color::from_rgba8(9, 200, 90, 255));
    logo.encode_png().unwrap()
  }

  #[test]
  fn a_logo_takes_the_place_of_the_face() {
    let middle = |logo: Option<&[u8]>| {
      let pixel = picture(&card("Name"), logo).pixel(152, 152).unwrap();
      [pixel.red(), pixel.green(), pixel.blue()]
    };
    assert_eq!(middle(Some(&png(3, 5))), [9, 200, 90]);
    assert_eq!(middle(Some(b"no picture")), middle(None));
  }

  #[test]
  fn the_logo_of_a_token_is_round_and_the_owner_has_a_small_one() {
    let logo = png(8, 8);
    let green = |is_round: bool, of_owner: Option<&[u8]>, x: u32, y: u32| {
      let card = Card {
        is_round,
        kind: String::new(),
        ..card("Name")
      };
      let drawn = draw(&card, Some(&logo), of_owner).unwrap();
      let pixel = Pixmap::decode_png(&drawn).unwrap().pixel(x, y).unwrap();
      [pixel.red(), pixel.green(), pixel.blue()] == [9, 200, 90]
    };
    let (corner, middle) = (64 + 16, 64 + 88);
    assert!(green(false, None, corner, corner) && !green(true, None, corner, corner));
    assert!(green(true, None, middle, middle));
    let (x, y) = (284 + 20, 168);
    assert!(green(true, Some(&logo), x, y) && !green(true, None, x, y));
  }

  #[test]
  fn what_is_no_small_picture_is_no_logo() {
    let good = png(256, 256);
    assert!(read_logo(&good).is_some());
    assert!(read_logo(&png(LARGEST_LOGO, 1)).is_some());
    // it says that it is as large as a wall, and would need that much memory
    let mut huge = good.clone();
    huge[16..24].fill(0x7f);
    let mut none = good.clone();
    none[16..24].fill(0);
    let half = &good[..good.len() / 2];
    let wide = png(LARGEST_LOGO + 1, 1);
    for broken in [
      b"".as_slice(),
      b"<svg/>",
      &good[..20],
      half,
      &huge,
      &none,
      &wide,
    ] {
      assert!(read_logo(broken).is_none());
    }
  }
}
