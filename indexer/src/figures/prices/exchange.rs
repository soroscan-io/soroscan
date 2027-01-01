use std::time::Duration;

use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;
use tokio::sync::Mutex;
use tokio::time::{Instant, sleep, sleep_until};

use super::Asset;
use super::rule::{Candle, HOUR};
use crate::error::{Error, Result};
use crate::figures::record::client;
use crate::remote::read_limited;

/// Horizon allows twice as many requests an hour.
const BETWEEN_REQUESTS: Duration = Duration::from_secs(2);
const PAUSES: [Duration; 3] = [
  Duration::from_secs(5),
  Duration::from_secs(20),
  Duration::from_secs(60),
];
const PER_PAGE: usize = 200;
const LONGEST_PAGE: usize = 1 << 20;

/// Asks Horizon for past trades, slowly.
pub struct Exchange {
  client: Client,
  url: Url,
  next: Mutex<Instant>,
}

#[derive(Deserialize)]
struct Page {
  #[serde(rename = "_embedded")]
  embedded: Embedded,
}

#[derive(Deserialize)]
struct Refusal {
  extras: Option<Extras>,
}

#[derive(Deserialize)]
struct Extras {
  invalid_field: String,
  reason: String,
}

#[derive(Deserialize)]
struct Embedded {
  records: Vec<Record>,
}

#[derive(Deserialize)]
struct Record {
  timestamp: String,
  base_volume: String,
  counter_volume: String,
  close_r: Ratio,
}

#[derive(Deserialize)]
struct Ratio {
  n: String,
  d: String,
}

impl Exchange {
  pub fn new(url: Url) -> Result<Self> {
    Ok(Self {
      client: client()?,
      url,
      next: Mutex::new(Instant::now()),
    })
  }

  /// The trades of each hour from `start` until `end`, both in seconds.
  /// Hours without a trade are left out.
  pub(super) async fn candles(
    &self,
    base: &Asset,
    counter: &Asset,
    mut start: i64,
    end: i64,
  ) -> Result<Vec<Candle>> {
    let mut candles: Vec<Candle> = Vec::new();
    // every page starts after the last hour of the one before
    while start < end {
      let page = self.page(base, counter, start, end).await?;
      let is_last = page.len() < PER_PAGE;
      let page = page.iter().map(|record| {
        candle(record).ok_or_else(|| Error::Unexpected("horizon: a trade is damaged".to_owned()))
      });
      for candle in page {
        let candle = candle?;
        if candle.at < start || candle.at >= end {
          return Err(Error::Unexpected("horizon: trades out of order".to_owned()));
        }
        start = candle.at.saturating_add(HOUR);
        if candle.close.0 > 0 && candle.close.1 > 0 {
          candles.push(candle);
        }
      }
      if is_last {
        break;
      }
    }
    Ok(candles)
  }

  async fn page(&self, base: &Asset, counter: &Asset, start: i64, end: i64) -> Result<Vec<Record>> {
    let mut url = self.url.clone();
    url.set_path("/trade_aggregations");
    {
      let mut query = url.query_pairs_mut();
      for (side, asset) in [("base", base), ("counter", counter)] {
        for (name, value) in named(asset) {
          query.append_pair(&format!("{side}_asset_{name}"), value);
        }
      }
      let period = [("start_time", start), ("end_time", end)];
      for (name, second) in period {
        query.append_pair(name, &format!("{second}000"));
      }
      query.append_pair("resolution", &format!("{HOUR}000"));
      query.append_pair("order", "asc");
      query.append_pair("limit", &PER_PAGE.to_string());
    }
    for pause in PAUSES {
      match self.ask(&url).await {
        Ok(records) => return Ok(records),
        Err(error) => eprintln!("prices: {error}"),
      }
      sleep(pause).await;
    }
    self.ask(&url).await
  }

  async fn ask(&self, url: &Url) -> Result<Vec<Record>> {
    let mut next = self.next.lock().await;
    sleep_until(*next).await;
    let now = Instant::now();
    *next = now.checked_add(BETWEEN_REQUESTS).unwrap_or(now);
    let response = self.client.get(url.clone()).send().await?;
    let status = response.status();
    let body = read_limited(response, LONGEST_PAGE).await?;
    let body = body.ok_or_else(|| Error::Unexpected("horizon: too large".to_owned()))?;
    if status == StatusCode::NOT_FOUND && is_unknown_asset(&body) {
      return Ok(Vec::new());
    }
    if status != StatusCode::OK {
      return Err(Error::Unexpected(format!("horizon answered {status}")));
    }
    let page: Page = serde_json::from_slice(&body)?;
    Ok(page.embedded.records)
  }
}

/// Nobody holds the token outside of contracts, so nobody trades it. An address
/// that is wrong gets the same status, but no field is named.
fn is_unknown_asset(body: &[u8]) -> bool {
  let refusal = serde_json::from_slice::<Refusal>(body).ok();
  let extras = refusal.and_then(|refusal| refusal.extras);
  extras.is_some_and(|extras| {
    let is_asset = ["base_asset", "counter_asset"].contains(&extras.invalid_field.as_str());
    is_asset && extras.reason == "not found"
  })
}

fn named(asset: &Asset) -> Vec<(&'static str, &str)> {
  let Some(issuer) = &asset.issuer else {
    return vec![("type", "native")];
  };
  let kind = if asset.code.len() <= 4 {
    "credit_alphanum4"
  } else {
    "credit_alphanum12"
  };
  vec![("type", kind), ("code", &asset.code), ("issuer", issuer)]
}

fn candle(record: &Record) -> Option<Candle> {
  let number = |text: &str| text.parse::<i128>().ok();
  Some(Candle {
    at: record.timestamp.parse::<i64>().ok()?.checked_div(1000)?,
    base: decimal(&record.base_volume)?,
    counter: decimal(&record.counter_volume)?,
    close: (number(&record.close_r.n)?, number(&record.close_r.d)?),
  })
}

/// An amount with up to seven decimals, in ten millionths.
fn decimal(text: &str) -> Option<i128> {
  let (whole, rest) = text.split_once('.').unwrap_or((text, ""));
  let is_number = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
  if whole.is_empty() || !is_number(whole) || !is_number(rest) || rest.len() > 7 {
    return None;
  }
  format!("{whole}{rest:0<7}").parse().ok()
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use axum::extract::{Query, State};
  use axum::routing::get;
  use axum::{Json, Router};
  use serde_json::{Value, json};
  use std::collections::HashMap;
  use std::sync::Arc;
  use tokio::net::TcpListener;

  type Asked = Arc<Mutex<Vec<HashMap<String, String>>>>;

  // a trade in every hour that is asked for
  async fn horizon(
    State(asked): State<Asked>,
    Query(query): Query<HashMap<String, String>>,
  ) -> Json<Value> {
    let number = |name: &str| query[name].parse::<i64>().unwrap();
    let (start, end) = (number("start_time"), number("end_time"));
    let hours = (start..end).step_by(3_600_000).take(200);
    let records = hours.map(|at| {
      json!({
        "timestamp": at.to_string(), "base_volume": "1.5",
        "counter_volume": "3.0000001", "close_r": {"n": "2", "d": "1"},
      })
    });
    let body = json!({"_embedded": {"records": records.collect::<Vec<_>>()}});
    asked.lock().await.push(query);
    Json(body)
  }

  #[tokio::test]
  async fn many_hours_are_read_page_by_page() {
    let asked = Asked::default();
    let app = Router::new()
      .route("/trade_aggregations", get(horizon))
      .with_state(Arc::clone(&asked));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    let exchange = Exchange::new(url.parse().unwrap()).unwrap();
    let (start, end) = (1000 * HOUR, 1250 * HOUR);
    let (native, usdc) = (Asset::native(), Asset::usdc());
    let candles = exchange.candles(&native, &usdc, start, end).await.unwrap();
    let hours: Vec<i64> = candles.iter().map(|candle| candle.at / HOUR).collect();
    assert_eq!(hours, (1000..1250).collect::<Vec<i64>>());
    let first = candles[0];
    assert_eq!((first.base, first.counter), (15_000_000, 30_000_001));
    assert_eq!(first.close, (2, 1));
    let asked = asked.lock().await;
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[0]["base_asset_type"], "native");
    assert_eq!(asked[0]["counter_asset_type"], "credit_alphanum4");
    assert_eq!(asked[1]["start_time"], (1200 * HOUR * 1000).to_string());
  }

  #[test]
  fn only_an_unknown_asset_has_no_trades() {
    let refusal = |extras: Value| json!({"status": 404, "extras": extras}).to_string();
    let extras = |field: &str, reason: &str| json!({"invalid_field": field, "reason": reason});
    let unknown = refusal(extras("base_asset", "not found"));
    assert!(is_unknown_asset(unknown.as_bytes()));
    let wrong = [
      refusal(extras("base_asset", "invalid")),
      refusal(extras("start_time", "not found")),
      refusal(Value::Null),
      json!({"status": 404}).to_string(),
      "not found".to_owned(),
    ];
    for body in wrong {
      assert!(!is_unknown_asset(body.as_bytes()), "{body}");
    }
  }

  #[test]
  fn reads_exact_decimals_only() {
    assert_eq!(decimal("12.3"), Some(123_000_000));
    assert_eq!(decimal("0.0000001"), Some(1));
    assert_eq!(decimal("7"), Some(70_000_000));
    for wrong in ["", ".5", "-1", "1.00000001", "1e5", "1.-2"] {
      assert_eq!(decimal(wrong), None, "{wrong}");
    }
  }
}
