//! Text as outlines, in the typefaces of the site.
//!
//! No line is ever wider than its room: the text gets smaller, goes on in the
//! next line, or ends with three dots. A letter that the typeface lacks becomes
//! a question mark, so that it shows where something was.

use tiny_skia::{Path, PathBuilder};
use ttf_parser::gpos::{PairAdjustment, PositioningSubtable};
use ttf_parser::{Face, GlyphId, OutlineBuilder, Tag};

// Geist, taken out of its packages on npm, one of which the site uses too
const PLAIN: &[u8] = include_bytes!("../../fonts/Geist.ttf");
const MONO: &[u8] = include_bytes!("../../fonts/GeistMono.ttf");

/// A typeface in one weight.
pub struct Letters {
  face: Face<'static>,
  /// How much of the size of a letter comes on top of its width.
  tracking: f32,
}

/// A size of letters, and how many lines there may be of them.
pub type Room = (f32, usize);

impl Letters {
  pub fn new(weight: f32, tracking: f32) -> Option<Self> {
    Self::of(PLAIN, weight, tracking)
  }

  /// All letters have the same width, for numbers and addresses.
  pub fn mono(weight: f32) -> Option<Self> {
    Self::of(MONO, weight, 0.0)
  }

  fn of(typeface: &'static [u8], weight: f32, tracking: f32) -> Option<Self> {
    let mut face = Face::parse(typeface, 0).ok()?;
    face.set_variation(Tag::from_bytes(b"wght"), weight)?;
    Some(Self { face, tracking })
  }

  fn unit(&self) -> f32 {
    f32::from(self.face.units_per_em())
  }

  /// How high a capital letter is that has this size.
  pub fn height(&self, size: f32) -> f32 {
    f32::from(self.face.capital_height().unwrap_or(0)) / self.unit() * size
  }

  // every letter with its place on the line, and the end of the last one
  fn placed(&self, text: &str) -> (Vec<(GlyphId, f32)>, f32) {
    let mut letters = Vec::new();
    let mut end = 0.0;
    let mut last = None;
    for letter in text.chars() {
      let known = self.face.glyph_index(letter);
      let Some(glyph) = known.or_else(|| self.face.glyph_index('?')) else {
        continue;
      };
      if let Some(last) = last {
        end += f32::from(self.kerning(last, glyph)) + self.tracking * self.unit();
      }
      letters.push((glyph, end));
      end += f32::from(self.face.glyph_hor_advance(glyph).unwrap_or(0));
      last = Some(glyph);
    }
    (letters, end)
  }

  // how much closer two letters stand to each other than others do
  fn kerning(&self, left: GlyphId, right: GlyphId) -> i16 {
    let Some(table) = self.face.tables().gpos else {
      return 0;
    };
    let pairs = table.lookups.into_iter().filter_map(|lookup| {
      let mut parts = lookup.subtables.into_iter::<PositioningSubtable<'_>>();
      parts.find_map(|part| match part {
        PositioningSubtable::Pair(pair) => pair_of(pair, left, right),
        PositioningSubtable::Single(_)
        | PositioningSubtable::Cursive(_)
        | PositioningSubtable::MarkToBase(_)
        | PositioningSubtable::MarkToLigature(_)
        | PositioningSubtable::MarkToMark(_)
        | PositioningSubtable::Context(_)
        | PositioningSubtable::ChainContext(_) => None,
      })
    });
    pairs.fold(0, i16::saturating_add)
  }

  pub fn width(&self, text: &str, size: f32) -> f32 {
    self.placed(text).1 / self.unit() * size
  }

  /// One line that stands on `y`, and whose first letter begins exactly at
  /// `x`. None for an empty one.
  pub fn outline(&self, text: &str, size: f32, x: f32, y: f32) -> Option<Path> {
    let (letters, _) = self.placed(text);
    let (first, _) = letters.first()?;
    let edge = self.face.glyph_hor_side_bearing(*first).unwrap_or(0);
    let scale = size / self.unit();
    let mut pen = Pen {
      path: PathBuilder::new(),
      scale,
      x,
      y,
    };
    for (glyph, place) in &letters {
      pen.x = x + (place - f32::from(edge)) * scale;
      self.face.outline_glyph(*glyph, &mut pen);
    }
    pen.path.finish()
  }

  /// The text in the first of these rooms that holds all of it, or else as
  /// much of it as the last one holds.
  pub fn fit(&self, text: &str, width: f32, rooms: &[Room]) -> (f32, Vec<String>) {
    let mut fitted = (0.0, Vec::new());
    for &(size, most) in rooms {
      let (lines, is_complete) = self.lines(text, size, width, most);
      fitted = (size, lines);
      if is_complete {
        break;
      }
    }
    fitted
  }

  // the lines of a text, and whether nothing of it is missing
  fn lines(&self, text: &str, size: f32, width: f32, most: usize) -> (Vec<String>, bool) {
    let mut lines: Vec<String> = Vec::new();
    let mut is_complete = true;
    for word in text.split(' ') {
      if let Some(line) = lines.last_mut() {
        let longer = format!("{line} {word}");
        if self.width(&longer, size) <= width {
          *line = longer;
          continue;
        }
        if lines.len() == most {
          let line = lines.pop().unwrap_or_default();
          lines.push(self.cut(&format!("{line} {word}"), size, width));
          return (lines, false);
        }
      }
      is_complete &= self.width(word, size) <= width;
      lines.push(self.cut(word, size, width));
    }
    (lines, is_complete)
  }

  // as much of a text as has room together with three dots
  fn cut(&self, text: &str, size: f32, width: f32) -> String {
    let (letters, end) = self.placed(text);
    let scale = size / self.unit();
    if end * scale <= width {
      return text.to_owned();
    }
    let begins_in_it = |(_, place): &&(GlyphId, f32)| place * scale <= width;
    let most = letters.iter().take_while(begins_in_it).count();
    let ends: Vec<usize> = text.char_indices().map(|(end, _)| end).take(most).collect();
    let mut cuts = ends.iter().rev().map(|end| {
      let start = text.get(..*end).unwrap_or_default();
      format!("{}...", start.trim_end())
    });
    let fits = |cut: &String| self.width(cut, size) <= width;
    cuts.find(fits).unwrap_or_default()
  }
}

fn pair_of(pair: PairAdjustment<'_>, left: GlyphId, right: GlyphId) -> Option<i16> {
  let place = pair.coverage().get(left)?;
  let (left, _) = match pair {
    PairAdjustment::Format1 { sets, .. } => sets.get(place)?.get(right)?,
    PairAdjustment::Format2 {
      classes: (first, second),
      matrix,
      ..
    } => matrix.get((first.get(left), second.get(right)))?,
  };
  Some(left.x_advance)
}

// letters are drawn upwards from the line, and pictures downwards
struct Pen {
  path: PathBuilder,
  scale: f32,
  x: f32,
  y: f32,
}

impl Pen {
  fn at(&self, x: f32, y: f32) -> (f32, f32) {
    (self.x + x * self.scale, self.y - y * self.scale)
  }
}

impl OutlineBuilder for Pen {
  fn move_to(&mut self, x: f32, y: f32) {
    let (x, y) = self.at(x, y);
    self.path.move_to(x, y);
  }

  fn line_to(&mut self, x: f32, y: f32) {
    let (x, y) = self.at(x, y);
    self.path.line_to(x, y);
  }

  fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
    let ((x1, y1), (x, y)) = (self.at(x1, y1), self.at(x, y));
    self.path.quad_to(x1, y1, x, y);
  }

  fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
    let (x1, y1) = self.at(x1, y1);
    let (x2, y2) = self.at(x2, y2);
    let (x, y) = self.at(x, y);
    self.path.cubic_to(x1, y1, x2, y2, x, y);
  }

  fn close(&mut self) {
    self.path.close();
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  fn letters() -> Letters {
    Letters::new(600.0, -0.025).unwrap()
  }

  #[test]
  fn letters_stand_as_far_apart_as_in_a_browser() {
    // measured there with the same file
    for (weight, text, width) in [
      (400.0, "Kraken", 317.4),
      (400.0, "Issued by GCIF...IYPU", 951.1),
      (400.0, "AVATAR To. LT", 622.1),
      (400.0, "\u{c5}ngstr\u{f6}m \u{e9}t\u{e9}", 618.6),
      (600.0, "7.4 million", 472.62),
      (600.0, "LAVA Tower, AWAY", 871.16),
      (600.0, "Transaction succeeded", 1110.04),
      (600.0, "2,652,335", 492.5),
    ] {
      let measured = Letters::new(weight, 0.0).unwrap().width(text, 100.0);
      let off = (measured / width - 1.0).abs();
      assert!(off < 0.004, "{text}: {measured}");
    }
  }

  #[test]
  fn numbers_and_addresses_have_letters_of_one_width() {
    let mono = Letters::mono(700.0).unwrap();
    for text in ["1111111", "MMMMMMM", "2.6 mil"] {
      assert!((mono.width(text, 100.0) - 420.0).abs() < 0.01, "{text}");
    }
  }

  #[test]
  fn a_text_gets_smaller_before_it_is_cut() {
    let letters = letters();
    let rooms = [(80.0, 1), (60.0, 1), (40.0, 2)];
    let fit = |text: &str| letters.fit(text, 400.0, &rooms);
    assert_eq!(fit("Kraken"), (80.0, vec!["Kraken".to_owned()]));
    assert_eq!(fit("Swap router"), (60.0, vec!["Swap router".to_owned()]));
    let (size, lines) = fit("Swap router of another project");
    assert_eq!((size, lines.len()), (40.0, 2));
    assert_eq!(lines.join(" "), "Swap router of another project");
    let (_, lines) = fit("Swap router of another project on a network with many of them");
    assert!(lines[1].ends_with("..."), "{lines:?}");
    let (_, lines) = fit("");
    assert_eq!(lines, [""]);
  }

  #[test]
  fn a_letter_that_is_missing_can_be_seen() {
    let letters = letters();
    let unknown = letters.width("\u{fffd}\u{4e2d}\u{1f600}", 50.0);
    assert!((unknown - letters.width("???", 50.0)).abs() < 0.01);
    assert!(letters.outline("\u{fffd}", 50.0, 0.0, 0.0).is_some());
    assert!(letters.outline(" ", 50.0, 0.0, 0.0).is_none());
  }

  proptest! {
    #[test]
    fn no_line_is_wider_than_its_room(text in "\\PC{0,300}", width in 60.0f32..900.0) {
      let letters = letters();
      let rooms = [(64.0, 1), (48.0, 3)];
      let (size, lines) = letters.fit(&text, width, &rooms);
      prop_assert!(lines.len() <= 3);
      for line in &lines {
        prop_assert!(letters.width(line, size) <= width, "{}", line);
      }
    }
  }
}
