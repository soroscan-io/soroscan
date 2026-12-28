//! Draws one picture after the other, and keeps them.
//!
//! Anybody can ask for the pictures of any number of pages, so drawing never
//! takes more than one core, and most of that is left free too. Who comes when
//! enough others wait gets nothing, and the web server has another picture for
//! that.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use futures_util::future::join;
use jiff::SignedDuration;
use reqwest::{Client, StatusCode, Url};
use tokio::sync::Semaphore;
use tokio::time::{sleep, timeout};

use super::card::Card;
use super::drawing::draw;
use crate::recent::Recent;
use crate::remote::read_limited;

const MOST_WAITING: usize = 8;
/// How much longer it rests after a picture than the picture took.
const REST: u32 = 3;

const MOST_KEPT: usize = 200;
const KEPT: SignedDuration = SignedDuration::from_hours(24);
const SHORTLY: SignedDuration = SignedDuration::from_mins(1);

const MOST_LOGOS: usize = 200;
const LARGEST_LOGO: usize = 512 << 10;
const PATIENCE_FOR_LOGO: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
  pub png: Bytes,
  /// It has all the logos that belong on it.
  pub is_complete: bool,
}

pub struct Gallery {
  client: Client,
  kept: Arc<Recent<Card, Picture>>,
  logos: Recent<Url, Option<Bytes>>,
  places: Semaphore,
  turn: Arc<Semaphore>,
}

impl Gallery {
  pub fn new(client: Client) -> Self {
    Self {
      client,
      kept: Arc::new(Recent::new(MOST_KEPT)),
      logos: Recent::new(MOST_LOGOS),
      places: Semaphore::new(MOST_WAITING),
      turn: Arc::new(Semaphore::new(1)),
    }
  }

  /// None when too many wait already. A picture that was begun is finished also
  /// when its caller leaves, and the next one gets it.
  pub async fn picture(&self, card: Card) -> Option<Picture> {
    if let Some(known) = self.kept.get(&card) {
      return Some(known);
    }
    let _place = self.places.try_acquire().ok()?;
    let of_owner = card.owner.as_ref().and_then(|owner| owner.logo.as_ref());
    let (logo, small) = join(self.logo(card.logo.as_ref()), self.logo(of_owner)).await;
    let is_complete =
      card.logo.is_some() == logo.is_some() && of_owner.is_some() == small.is_some();
    let turn = Arc::clone(&self.turn).acquire_owned().await.ok()?;
    // somebody else may have waited for the same one
    if let Some(known) = self.kept.get(&card) {
      return Some(known);
    }
    let kept = Arc::clone(&self.kept);
    let work = async move {
      let started = Instant::now();
      let drawing = {
        let card = card.clone();
        tokio::task::spawn_blocking(move || draw(&card, logo.as_deref(), small.as_deref()))
      };
      let png = drawing.await.ok()?.map(Bytes::from);
      let rest = started.elapsed().saturating_mul(REST);
      tokio::spawn(async move {
        sleep(rest).await;
        drop(turn);
      });
      let picture = Picture {
        png: png?,
        is_complete,
      };
      let time = if is_complete { KEPT } else { SHORTLY };
      kept.put(card, picture.clone(), time);
      Some(picture)
    };
    tokio::spawn(work).await.ok()?
  }

  async fn logo(&self, url: Option<&Url>) -> Option<Bytes> {
    let url = url?;
    if let Some(known) = self.logos.get(url) {
      return known;
    }
    let read = async {
      let response = self.client.get(url.clone()).send().await.ok()?;
      let is_there = response.status() == StatusCode::OK;
      let response = is_there.then_some(response)?;
      read_limited(response, LARGEST_LOGO).await.ok()?
    };
    let logo = timeout(PATIENCE_FOR_LOGO, read).await.ok().flatten();
    let logo = logo.map(Bytes::from);
    let time = if logo.is_some() { KEPT } else { SHORTLY };
    self.logos.put(url.clone(), logo.clone(), time);
    logo
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pages::face::Face;
  use crate::server::{Limits, serve};
  use axum::Router;
  use futures_util::future::join_all;
  use std::sync::Mutex;
  use tiny_skia::{Color, Pixmap};
  use tokio::net::TcpListener;
  use tokio::task::yield_now;

  const MINUTE: Duration = Duration::from_secs(60);

  fn card(name: &str) -> Card {
    Card {
      face: Face::Xlm,
      logo: None,
      is_round: false,
      behind: Face::Xlm,
      warning: None,
      name: name.to_owned(),
      kind: String::new(),
      owner: None,
      identifier: None,
      says: None,
      numbers: Vec::new(),
    }
  }

  fn gallery() -> Gallery {
    Gallery::new(Client::new())
  }

  // where the bytes lie, which are others when it was drawn again
  fn place(picture: Option<Picture>) -> usize {
    picture.unwrap().png.as_ptr().addr()
  }

  #[tokio::test(start_paused = true)]
  async fn a_picture_is_drawn_once() {
    let gallery = gallery();
    let asked = (0..5).map(|_| gallery.picture(card("a")));
    let mut places: Vec<usize> = join_all(asked).await.into_iter().map(place).collect();
    places.push(place(gallery.picture(card("a")).await));
    places.dedup();
    assert_eq!(places.len(), 1);
    assert_ne!(place(gallery.picture(card("b")).await), places[0]);
  }

  #[tokio::test(start_paused = true)]
  async fn who_comes_when_enough_wait_gets_nothing() {
    let gallery = gallery();
    let turn = Arc::clone(&gallery.turn).acquire_owned().await.unwrap();
    let asked = (0..11).map(|number| {
      let picture = gallery.picture(card(&number.to_string()));
      timeout(MINUTE, picture)
    });
    let answers = join_all(asked).await;
    let waited = answers.iter().filter(|answer| answer.is_err()).count();
    let refused = answers.iter().filter(|answer| **answer == Ok(None)).count();
    assert_eq!((waited, refused), (8, 3));
    // they have left, and it goes on
    drop(turn);
    assert!(gallery.picture(card("a")).await.is_some());
  }

  #[tokio::test(start_paused = true)]
  async fn it_rests_after_each_picture() {
    let gallery = gallery();
    gallery.picture(card("a")).await.unwrap();
    assert_eq!(gallery.turn.available_permits(), 0);
    sleep(MINUTE).await;
    assert_eq!(gallery.turn.available_permits(), 1);
  }

  #[tokio::test(start_paused = true)]
  async fn who_leaves_early_finds_it_the_next_time() {
    let gallery = gallery();
    tokio::select! {
      biased;
      _ = gallery.picture(card("a")) => {}
      () = yield_now() => {}
    }
    assert!(gallery.kept.get(&card("a")).is_none());
    sleep(MINUTE).await;
    assert!(gallery.kept.get(&card("a")).is_some());
  }

  #[tokio::test]
  async fn a_logo_is_asked_for_once_and_again_after_an_error() {
    let mut logo = Pixmap::new(4, 4).unwrap();
    logo.fill(Color::from_rgba8(9, 200, 90, 255));
    let logo = logo.encode_png().unwrap();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let url = Url::parse(&url).unwrap();
    let log = Arc::clone(&asked);
    let routes = Router::new().fallback(async move |uri: axum::http::Uri| {
      log.lock().unwrap().push(uri.path().to_owned());
      match uri.path() {
        "/good.png" => (StatusCode::OK, logo),
        "/huge.png" => (StatusCode::OK, vec![0; LARGEST_LOGO + 1]),
        _ => (StatusCode::NOT_FOUND, logo),
      }
    });
    tokio::spawn(serve(listener, routes, Limits::default()));

    let gallery = gallery();
    for (path, is_good) in [
      ("/good.png", true),
      ("/huge.png", false),
      ("/none.png", false),
    ] {
      let url = url.join(path).unwrap();
      for _ in 0..3 {
        assert_eq!(gallery.logo(Some(&url)).await.is_some(), is_good, "{path}");
      }
      let left = gallery.logos.time_left(&url).unwrap();
      assert_eq!(left > SHORTLY, is_good, "{path}");
      let mut card = card(path);
      card.logo = Some(url);
      let picture = gallery.picture(card.clone()).await.unwrap();
      assert_eq!(picture.is_complete, is_good, "{path}");
      let left = gallery.kept.time_left(&card).unwrap();
      assert_eq!(left > SHORTLY, is_good, "{path}");
    }
    assert_eq!(
      *asked.lock().unwrap(),
      ["/good.png", "/huge.png", "/none.png"]
    );
  }
}
