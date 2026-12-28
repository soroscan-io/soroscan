//! The picture that the site gives a thing. It is made from the name of the
//! thing alone, so there always is one, and it is the same as in the app.

use stellar_strkey::ed25519;
use tiny_skia::Color;

use super::address::{base_of, contract_key};

pub type Rgb = [u8; 3];
pub type Squares = [[bool; 7]; 7];

const BITS: [u8; 8] = [0x80, 0x40, 0x20, 0x10, 8, 4, 2, 1];

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Face {
  /// Of an address, or of all things of one sort.
  Squares {
    color: Rgb,
    rows: Squares,
  },
  /// Of a token: how its name begins, white on this color.
  Letter {
    letter: char,
    color: Rgb,
  },
  Xlm,
}

impl Face {
  /// The face after SEP-33: the second byte gives the color, the bits behind
  /// it the squares, and the right side mirrors the left. None for what is no
  /// address.
  pub fn of_address(address: &str) -> Option<Self> {
    let account = ed25519::PublicKey::from_string(&base_of(address));
    let key = match account {
      Ok(ed25519::PublicKey(key)) => key,
      Err(_) => contract_key(address)?,
    };
    let [_, hue, cells @ ..] = key;
    let mut bits = cells
      .iter()
      .flat_map(|byte| BITS.map(|bit| byte & bit != 0));
    let mut next = || bits.next().unwrap_or_default();
    let rows = std::array::from_fn(|_| {
      let [a, b, c, middle] = [next(), next(), next(), next()];
      [a, b, c, middle, c, b, a]
    });
    Some(Self::Squares {
      color: bright(hue),
      rows,
    })
  }

  pub fn of_token(code: &str) -> Self {
    let hash = code.bytes().fold(0u32, |hash, byte| {
      hash.wrapping_mul(31).wrapping_add(u32::from(byte))
    });
    Self::Letter {
      letter: code.chars().next().unwrap_or('?'),
      color: dark(u16::try_from(hash % 360).unwrap_or(0)),
    }
  }

  /// One of the drawings of the site, written as it is there.
  pub fn drawn(color: Rgb, rows: [&[u8; 7]; 7]) -> Self {
    Self::Squares {
      color,
      rows: rows.map(|row| row.map(|cell| cell == b'#')),
    }
  }
}

fn rgb(red: f32, green: f32, blue: f32) -> Rgb {
  let color = Color::from_rgba(red, green, blue, 1.0).unwrap_or(Color::BLACK);
  let color = color.to_color_u8();
  [color.red(), color.green(), color.blue()]
}

// the color of an address: a saturation of 0.7 and a brightness of 0.8
fn bright(hue: u8) -> Rgb {
  let sector = f32::from(hue) / 255.0 * 6.0;
  let channel = |offset: f32| {
    let position = (offset + sector) % 6.0;
    let drop = position.min(4.0 - position).clamp(0.0, 1.0);
    0.8 * (1.0 - 0.7 * drop)
  };
  rgb(channel(5.0), channel(3.0), channel(1.0))
}

// the color of a token: a saturation of 55% and a lightness of 45%
fn dark(degrees: u16) -> Rgb {
  let (most, least) = (0.6975, 0.2025);
  let from_middle = (f32::from(degrees) / 60.0 % 2.0 - 1.0).abs();
  let between = most - (most - least) * from_middle;
  match degrees / 60 {
    0 => rgb(most, between, least),
    1 => rgb(between, most, least),
    2 => rgb(least, most, between),
    3 => rgb(least, between, most),
    4 => rgb(between, least, most),
    _ => rgb(most, least, between),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::examples::cases;

  fn told([red, green, blue]: Rgb) -> String {
    format!("rgb({red}, {green}, {blue})")
  }

  #[test]
  fn an_address_has_the_face_that_the_app_gives_it() {
    let cases = cases();
    let faces = cases["faces"].as_array().unwrap();
    assert!(faces.len() > 5);
    for case in faces {
      let address = case["address"].as_str().unwrap();
      let Some(Face::Squares { color, rows }) = Face::of_address(address) else {
        panic!("{address}");
      };
      assert_eq!(case["color"], told(color), "{address}");
      let rows = rows.map(|row| row.map(|cell| if cell { '#' } else { '.' }));
      let rows = rows.map(|row| row.iter().collect::<String>());
      assert_eq!(case["rows"], serde_json::json!(rows), "{address}");
    }
    assert_eq!(Face::of_address("nobody"), None);
  }

  #[test]
  fn a_token_has_the_letter_that_the_app_gives_it() {
    let cases = cases();
    let tokens = cases["tokenFaces"].as_array().unwrap();
    assert!(tokens.len() > 3);
    for case in tokens {
      let code = case["code"].as_str().unwrap();
      let Face::Letter { letter, color } = Face::of_token(code) else {
        panic!("{code}");
      };
      assert_eq!(case["letter"], letter.to_string(), "{code}");
      assert_eq!(case["color"], told(color), "{code}");
    }
  }
}
