use std::time::Duration;

use deadpool_postgres::Pool;
use jiff::{SignedDuration, Timestamp};
use reqwest::Client;
use reqwest::header::CONTENT_TYPE;

use crate::error::{Error, Result};
use crate::query::{Freshness, freshness};

const CHECK_INTERVAL: Duration = Duration::from_secs(60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

// normal lag is seconds; ten minutes leaves room for a restart
const BEHIND_LIMIT: SignedDuration = SignedDuration::from_mins(10);
const REMINDER_PERIOD: SignedDuration = SignedDuration::from_hours(6);

/// Decides when to raise the alarm. It runs outside the indexer, so that it
/// still speaks when the indexer has died.
#[derive(Debug)]
struct Alarm {
  healthy_at: Timestamp,
  alerted_at: Option<Timestamp>,
}

#[derive(Debug, PartialEq, Eq)]
enum Notice {
  Problem(String),
  Recovered,
}

impl Alarm {
  fn new(now: Timestamp) -> Self {
    Self {
      healthy_at: now,
      alerted_at: None,
    }
  }

  // `reading` is None when the database could not be read
  fn check(&mut self, reading: Option<Option<Freshness>>, now: Timestamp) -> Option<Notice> {
    let problem = self.problem(reading, now);
    match (problem, self.alerted_at) {
      (None, None) => None,
      (None, Some(_)) => Some(Notice::Recovered),
      (Some(_), Some(at)) if now.duration_since(at) < REMINDER_PERIOD => None,
      (Some(problem), _) => Some(Notice::Problem(problem)),
    }
  }

  // called only once the message has arrived, so a lost one is sent again
  fn delivered(&mut self, notice: &Notice, now: Timestamp) {
    self.alerted_at = match notice {
      Notice::Problem(_) => Some(now),
      Notice::Recovered => None,
    };
  }

  fn problem(&mut self, reading: Option<Option<Freshness>>, now: Timestamp) -> Option<String> {
    match reading {
      None if now.duration_since(self.healthy_at) < BEHIND_LIMIT => None,
      None => Some("Soroscan database cannot be read.".to_owned()),
      Some(None) => Some("Soroscan index is empty.".to_owned()),
      Some(Some(fresh)) => {
        let behind = now.duration_since(fresh.closed_at);
        if behind < BEHIND_LIMIT {
          self.healthy_at = now;
          return None;
        }
        Some(format!(
          "Soroscan index is {} behind. Last ledger: {}, closed {}.",
          duration_text(behind),
          fresh.last_ledger,
          fresh.closed_at.strftime("%Y-%m-%d %H:%M UTC")
        ))
      }
    }
  }
}

fn duration_text(duration: SignedDuration) -> String {
  let minutes = duration.as_mins();
  match (minutes.div_euclid(60), minutes.rem_euclid(60)) {
    (0, minutes) => format!("{minutes} minutes"),
    (hours, minutes) => format!("{hours} h {minutes} min"),
  }
}

/// Checks the index every minute and posts to `alert_url` when it falls behind.
pub async fn watch(pool: &Pool, alert_url: &str) -> Result<()> {
  let client = Client::builder().timeout(Duration::from_secs(15)).build()?;
  let mut alarm = Alarm::new(Timestamp::now());
  let mut ticker = tokio::time::interval(CHECK_INTERVAL);
  loop {
    ticker.tick().await;
    let reading = match tokio::time::timeout(CHECK_TIMEOUT, freshness(pool)).await {
      Ok(Ok(reading)) => Some(reading),
      Ok(Err(error)) => {
        eprintln!("watch: {error}");
        None
      }
      Err(_) => {
        eprintln!("watch: the database did not answer in time");
        None
      }
    };
    let Some(notice) = alarm.check(reading, Timestamp::now()) else {
      continue;
    };
    let text = match &notice {
      Notice::Problem(problem) => problem.clone(),
      Notice::Recovered => "Soroscan index is up to date again.".to_owned(),
    };
    match post(&client, alert_url, text).await {
      Ok(()) => alarm.delivered(&notice, Timestamp::now()),
      Err(error) => eprintln!("watch: send alarm: {error}"),
    }
  }
}

async fn post(client: &Client, url: &str, text: String) -> Result<()> {
  let request = client.post(url).header(CONTENT_TYPE, "text/plain");
  let status = request.body(text).send().await?.status();
  if !status.is_success() {
    return Err(Error::Usage(format!("the alarm address answered {status}")));
  }
  Ok(())
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::server::Limits;
  use reqwest::StatusCode;

  struct Fixture {
    alarm: Alarm,
    closed_at: Timestamp,
    now: Timestamp,
    readable: bool,
    online: bool,
    sent: Vec<String>,
  }

  impl Fixture {
    fn new() -> Self {
      let now = Timestamp::from_second(1_797_606_000).unwrap();
      Self {
        alarm: Alarm::new(now),
        closed_at: now,
        now,
        readable: true,
        online: true,
        sent: Vec::new(),
      }
    }

    // one check a minute, as the service does
    fn pass(&mut self, minutes: i64) {
      for _ in 0..minutes {
        self.now += SignedDuration::from_mins(1);
        let fresh = Freshness {
          last_ledger: 100,
          closed_at: self.closed_at,
        };
        let reading = self.readable.then_some(Some(fresh));
        if let Some(notice) = self.alarm.check(reading, self.now)
          && self.online
        {
          self.alarm.delivered(&notice, self.now);
          self.sent.push(match notice {
            Notice::Problem(text) => text,
            Notice::Recovered => "recovered".to_owned(),
          });
        }
      }
    }
  }

  #[test]
  fn fires_once_then_reports_recovery() {
    let mut fixture = Fixture::new();
    fixture.pass(9);
    assert!(fixture.sent.is_empty());
    fixture.pass(180);
    assert_eq!(fixture.sent.len(), 1);
    assert!(fixture.sent[0].contains("10 minutes behind. Last ledger: 100"));
    fixture.closed_at = fixture.now;
    fixture.pass(5);
    assert_eq!(fixture.sent[1..], ["recovered"]);
  }

  #[test]
  fn repeats_every_six_hours() {
    let mut fixture = Fixture::new();
    fixture.pass(41 * 60);
    assert_eq!(fixture.sent.len(), 7);
    assert!(fixture.sent[6].contains("36 h 10 min"));
  }

  #[test]
  fn an_unreadable_database_is_an_alarm() {
    let mut fixture = Fixture::new();
    fixture.readable = false;
    fixture.pass(9);
    assert!(fixture.sent.is_empty());
    fixture.pass(2);
    assert_eq!(fixture.sent, ["Soroscan database cannot be read."]);
  }

  #[test]
  fn a_lost_message_is_sent_again() {
    let mut fixture = Fixture::new();
    fixture.online = false;
    fixture.pass(20);
    fixture.online = true;
    fixture.pass(1);
    assert!(fixture.sent[0].contains("21 minutes behind"));
  }

  #[tokio::test]
  async fn a_refused_message_is_an_error() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let accept = |body: String| async move {
      if body == "behind" {
        StatusCode::OK
      } else {
        StatusCode::FORBIDDEN
      }
    };
    let routes = axum::Router::new().route("/", axum::routing::post(accept));
    tokio::spawn(crate::server::serve(listener, routes, Limits::default()));
    let client = Client::new();
    post(&client, &url, "behind".to_owned()).await.unwrap();
    assert!(post(&client, &url, "other".to_owned()).await.is_err());
  }
}
