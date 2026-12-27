use std::io::Cursor;

use axum::body::Bytes;
use image::codecs::png::{CompressionType, FilterType as RowFilter, PngEncoder};
use image::imageops::{FilterType, overlay};
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageReader, Limits, Rgba, RgbaImage};

/// Sharp wherever a page shows one, also on a phone with three dots a pixel.
const LONGEST_SIDE: u32 = 128;
// a small file can unpack to a huge picture
const MAX_DOTS: u64 = 24_000_000;
const MAX_UNPACKED_BYTES: u64 = 96 * 1024 * 1024;
const MAX_PROFILE_BYTES: usize = 4096;

#[derive(Debug, Clone)]
pub struct Picture {
  pub body: Bytes,
  pub content_type: &'static str,
}

/// Makes a picture small enough for a page. None for what is no PNG, JPEG,
/// WebP or GIF, whatever it claims to be, and for one that is broken or huge.
pub fn shrink(body: Vec<u8>) -> Option<Picture> {
  let mut reader = ImageReader::new(Cursor::new(&body))
    .with_guessed_format()
    .ok()?;
  let format = reader.format()?;
  let mut limits = Limits::default();
  limits.max_alloc = Some(MAX_UNPACKED_BYTES);
  reader.limits(limits);
  let mut decoder = reader.into_decoder().ok()?;
  let (width, height) = decoder.dimensions();
  let dots = u64::from(width).saturating_mul(height.into());
  if dots > MAX_DOTS || decoder.total_bytes() > MAX_UNPACKED_BYTES {
    return None;
  }
  let orientation = decoder.orientation().ok()?;
  let profile = decoder.icc_profile().ok()?;
  let mut picture = DynamicImage::from_decoder(decoder).ok()?;
  picture.apply_orientation(orientation);
  let is_small = picture.width().max(picture.height()) <= LONGEST_SIDE;

  let mut redrawn = Vec::new();
  let mut encoder =
    PngEncoder::new_with_quality(&mut redrawn, CompressionType::Best, RowFilter::Adaptive);
  if let Some(profile) = profile
    && profile.len() <= MAX_PROFILE_BYTES
    && picture.color().has_color()
  {
    encoder.set_icc_profile(profile).ok()?;
  }
  let mut picture = fit(picture, LONGEST_SIDE);
  let needs_white = is_lost_in_the_dark(&picture);
  if needs_white {
    picture = on_white(picture);
  }
  picture.write_with_encoder(encoder).ok()?;

  let is_fine = is_small && !needs_white && orientation == Orientation::NoTransforms;
  Some(if is_fine && body.len() <= redrawn.len() {
    Picture {
      body: body.into(),
      content_type: format.to_mime_type(),
    }
  } else {
    Picture {
      body: redrawn.into(),
      content_type: "image/png",
    }
  })
}

/// A black drawing that shows the page through it. Pages show the round
/// middle of a picture only, so its corners do not count.
fn is_lost_in_the_dark(picture: &DynamicImage) -> bool {
  let DynamicImage::ImageRgba8(dots) = picture else {
    return false;
  };
  let [width, height] = [dots.width(), dots.height()].map(f64::from);
  let radius = width.max(height) / 2.0;
  let [mut clear, mut shown, mut dark] = [0.0; 3];
  for (x, y, Rgba([red, green, blue, alpha])) in dots.enumerate_pixels() {
    let from_middle = (f64::from(x) + 0.5 - width / 2.0).hypot(f64::from(y) + 0.5 - height / 2.0);
    if from_middle > radius {
      continue;
    }
    let share = f64::from(*alpha) / 255.0;
    clear += 1.0 - share;
    shown += share;
    if *red.max(green).max(blue) < 70 {
      dark += share;
    }
  }
  clear > (clear + shown) / 10.0 && dark > shown * 0.9
}

fn on_white(picture: DynamicImage) -> DynamicImage {
  let drawing = fit(picture, LONGEST_SIDE / 3 * 2);
  let [width, height] = [drawing.width(), drawing.height()];
  // half as large again, so that all of it lies inside the circle of a page
  let side = width.max(height).saturating_mul(3) / 2;
  let mut sheet = RgbaImage::from_pixel(side, side, Rgba([255; 4]));
  let [left, top] = [width, height].map(|length| i64::from(side.abs_diff(length) / 2));
  overlay(&mut sheet, &drawing, left, top);
  sheet.into()
}

/// Shrinks a picture until its longer side fits, and leaves a small one alone.
fn fit(picture: DynamicImage, side: u32) -> DynamicImage {
  let is_small = picture.width().max(picture.height()) <= side;
  let shrunk = |large: DynamicImage| {
    let filter = FilterType::CatmullRom; // sharp, with hardly a ring around edges
    large.resize(side, side, filter)
  };
  match (is_small, picture.color().has_alpha()) {
    (true, false) => picture.into_rgb8().into(),
    (true, true) => picture.into_rgba8().into(),
    (false, false) => shrunk(picture.into_rgb8().into()),
    // a dot that cannot be seen has a color too, which must not leak into
    // the edges, so each one counts for as much as it shows
    (false, true) => {
      let mut dots = picture.into_rgba8();
      for Rgba([red, green, blue, alpha]) in dots.pixels_mut() {
        for color in [red, green, blue] {
          *color = share(*color, *alpha);
        }
      }
      let mut dots = shrunk(dots.into()).into_rgba32f();
      for Rgba([red, green, blue, alpha]) in dots.pixels_mut() {
        if *alpha > 0.0 {
          for color in [red, green, blue] {
            *color /= *alpha;
          }
        }
      }
      DynamicImage::from(dots).into_rgba8().into()
    }
  }
}

fn share(color: u8, alpha: u8) -> u8 {
  let product = u16::from(color).saturating_mul(u16::from(alpha));
  u8::try_from(product.saturating_add(127) / 255).unwrap_or(u8::MAX)
}

#[cfg(test)]
pub mod fake {
  use super::*;

  pub fn png(picture: impl Into<DynamicImage>) -> Vec<u8> {
    let mut body = Vec::new();
    // as small as the real one gets it, which therefore keeps it as it is
    let encoder =
      PngEncoder::new_with_quality(&mut body, CompressionType::Best, RowFilter::Adaptive);
    picture.into().write_with_encoder(encoder).unwrap();
    body
  }
}

#[cfg(test)]
mod tests {
  use image::codecs::jpeg::JpegEncoder;
  use image::{ImageFormat, Rgb, RgbImage, RgbaImage};

  use super::fake::png;
  use super::*;

  fn open(picture: &Picture) -> DynamicImage {
    assert_eq!(picture.content_type, "image/png");
    image::load_from_memory_with_format(&picture.body, ImageFormat::Png).unwrap()
  }

  // every dot has a color of its own, so no format can make it small
  fn noise(width: u32, height: u32) -> RgbImage {
    let mut state = 1_u32;
    RgbImage::from_fn(width, height, |_, _| {
      state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
      let [red, green, blue, _] = state.to_be_bytes();
      Rgb([red, green, blue])
    })
  }

  #[test]
  fn shrinks_a_large_picture_and_keeps_its_shape() {
    let large = png(noise(1080, 540));
    assert!(large.len() > 512 * 1024);
    let small = shrink(large).unwrap();
    assert!(small.body.len() < 50 * 1024);
    let small = open(&small);
    assert_eq!((small.width(), small.height()), (128, 64));
  }

  #[test]
  fn a_small_picture_stays_as_it_is() {
    let mut body = Vec::new();
    let encoder = JpegEncoder::new_with_quality(&mut body, 60);
    noise(64, 64).write_with_encoder(encoder).unwrap();
    let same = shrink(body.clone()).unwrap();
    assert_eq!(
      (same.content_type, &same.body[..]),
      ("image/jpeg", &body[..])
    );
  }

  #[test]
  fn what_cannot_be_seen_does_not_darken_the_edges() {
    let disc = RgbaImage::from_fn(600, 600, |x, y| {
      if x.abs_diff(300).pow(2) + y.abs_diff(300).pow(2) < 280 * 280 {
        Rgba([255, 200, 0, 255])
      } else {
        Rgba([0, 0, 0, 0])
      }
    });
    let small = open(&shrink(png(disc)).unwrap()).into_rgba8();
    let mut edges = 0;
    for Rgba([red, green, blue, alpha]) in small.pixels() {
      // the last trace of a dot has too few steps left to tell its color
      if *alpha > 24 {
        assert!(*red > 240 && green.abs_diff(200) < 12 && *blue < 12);
        edges += u32::from(*alpha < 230);
      }
    }
    assert!(edges > 100, "only {edges} dots at the edge");
  }

  #[test]
  fn a_black_drawing_gets_a_white_sheet() {
    let bars = |color: u8, back: u8| {
      RgbaImage::from_fn(200, 200, |_, y| {
        let alpha = if y % 50 < 25 { 255 } else { back };
        Rgba([color, color, color, alpha])
      })
    };
    let seen = |picture| {
      let small = open(&shrink(png(picture)).unwrap()).into_rgba8();
      [small.get_pixel(64, 4), small.get_pixel(64, 26)].map(|dot| dot.0)
    };
    assert_eq!(seen(bars(20, 0)), [[255; 4], [20, 20, 20, 255]]);
    // these can be seen as they are: a light one, and one that fills its place
    assert_eq!(seen(bars(200, 0))[0], [200, 200, 200, 255]);
    assert_eq!(seen(bars(20, 255))[0], [20, 20, 20, 255]);
  }

  #[test]
  fn a_picture_that_is_stored_on_its_side_is_stood_up() {
    // one entry of EXIF: "turn by a quarter to see it"
    let turned: &[u8] = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    let mut body = Vec::new();
    let mut encoder = JpegEncoder::new(&mut body);
    encoder.set_exif_metadata(turned.to_vec()).unwrap();
    noise(60, 20).write_with_encoder(encoder).unwrap();
    let upright = open(&shrink(body).unwrap());
    assert_eq!((upright.width(), upright.height()), (20, 60));
  }

  #[test]
  fn keeps_what_says_how_its_colors_are_meant() {
    let mut body = Vec::new();
    let mut encoder = PngEncoder::new(&mut body);
    encoder.set_icc_profile(b"wide colors".to_vec()).unwrap();
    noise(300, 300).write_with_encoder(encoder).unwrap();
    let small = shrink(body).unwrap();
    let mut decoder = ImageReader::with_format(Cursor::new(&small.body), ImageFormat::Png)
      .into_decoder()
      .unwrap();
    assert_eq!(decoder.icc_profile().unwrap().unwrap(), b"wide colors");
  }

  #[test]
  fn refuses_what_is_no_picture_or_too_much_of_one() {
    let whole = png(noise(200, 200));
    let half = whole[..whole.len() / 2].to_vec();
    let too_large = png(RgbImage::new(6000, 4001));
    // few enough dots, but with more bytes each than there is room for
    let too_deep = png(image::ImageBuffer::<Rgba<u16>, _>::new(4096, 3073));
    for body in [
      Vec::new(),
      b"<html>not found</html>".to_vec(),
      b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec(),
      half,
      too_large,
      too_deep,
    ] {
      assert!(shrink(body).is_none());
    }
  }
}
