use std::collections::HashMap;

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use deadpool_postgres::Pool;
use jiff::Timestamp;
use serde::Serialize;
use stellar_strkey::Contract;

use crate::api::{counted, failed, given, parse_contracts, refuse};
use crate::error::Result;
use crate::figures::members::{self, Members};
use crate::figures::model::{Figures, Holdings};
use crate::figures::store::{newest, since};
use crate::figures::value::{LeftOut, MOST_NAMED, Origin, Value, values, with_named};

const HOURLY: u16 = 7;
const DAYS: [u16; 4] = [HOURLY, 30, 90, 365];
const DEFAULT_DAYS: u16 = 30;

#[derive(Serialize)]
struct FiguresOut {
  contract: String,
  #[serde(flatten)]
  origin: Option<Origin>,
  taken_at: Timestamp,
  ledger: u32,
  /// It ran code that anybody could have written, so this is only its word.
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  unproven: bool,
  kind: &'static str,
  #[serde(flatten)]
  holdings: Holdings,
}

impl FiguresOut {
  fn new(figures: Figures, members: &Members) -> Self {
    Self {
      contract: format!("{}", Contract(figures.contract)),
      origin: members.get(&figures.contract).map(Origin::from),
      taken_at: figures.taken_at,
      ledger: figures.ledger,
      unproven: !figures.is_proven,
      kind: figures.holdings.kind(),
      holdings: figures.holdings,
    }
  }
}

#[derive(Serialize)]
struct Page {
  figures: Vec<FiguresOut>,
}

pub(super) fn routes(pool: Pool) -> Router {
  Router::new()
    .route("/contracts/figures", get(newest_figures))
    .route("/contracts/value", get(value_of_contracts))
    .route("/contracts/{id}/figures", get(figures_of_contract))
    .with_state(pool)
}

fn answer(what: &str, found: Result<(Vec<Figures>, Members)>) -> Response {
  match found {
    Ok((figures, members)) => counted(&Page {
      figures: figures
        .into_iter()
        .map(|figures| FiguresOut::new(figures, &members))
        .collect(),
    }),
    Err(error) => failed(&format!("figures {what}"), &error),
  }
}

async fn newest_figures(
  State(pool): State<Pool>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  match parse_contracts(&params) {
    Ok(contracts) => answer("of a list", newest_of(&pool, contracts).await),
    Err(message) => refuse(StatusCode::BAD_REQUEST, message),
  }
}

async fn newest_of(pool: &Pool, asked: Vec<[u8; 32]>) -> Result<(Vec<Figures>, Members)> {
  let (contracts, members) = with_named(pool, asked, MOST_NAMED).await?;
  Ok((newest(pool, &contracts).await?, members))
}

async fn past_of(pool: &Pool, contract: [u8; 32], days: u16) -> Result<(Vec<Figures>, Members)> {
  let members = members::of(pool, &[contract], 0).await?;
  let figures = since(pool, contract, Timestamp::now(), days, days == HOURLY).await?;
  Ok((figures, members))
}

async fn figures_of_contract(
  State(pool): State<Pool>,
  Path(id): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let Ok(contract) = Contract::from_string(&id) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid contract address");
  };
  let Some(days) = parse_days(&params) else {
    return refuse(StatusCode::BAD_REQUEST, "days must be 7, 30, 90 or 365");
  };
  answer(&id, past_of(&pool, contract.0, days).await)
}

#[derive(Serialize)]
struct Values {
  values: Vec<Value>,
  #[serde(skip_serializing_if = "Option::is_none")]
  left_out: Option<LeftOut>,
}

async fn value_of_contracts(
  State(pool): State<Pool>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let days = match given(&params, "days") {
    None => None,
    Some(_) => match parse_days(&params) {
      Some(days) => Some(days),
      None => return refuse(StatusCode::BAD_REQUEST, "days must be 7, 30, 90 or 365"),
    },
  };
  let contracts = match given(&params, "contracts").map(|_| parse_contracts(&params)) {
    None if days.is_some() => {
      return refuse(StatusCode::BAD_REQUEST, "days needs contracts");
    }
    None => None,
    Some(Ok(contracts)) => Some(contracts),
    Some(Err(message)) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  match values(&pool, contracts, days, Timestamp::now()).await {
    Ok((values, left_out)) => counted(&Values { values, left_out }),
    Err(error) => failed("value of contracts", &error),
  }
}

fn parse_days(params: &HashMap<String, String>) -> Option<u16> {
  let Some(raw) = given(params, "days") else {
    return Some(DEFAULT_DAYS);
  };
  DAYS.into_iter().find(|days| days.to_string() == *raw)
}
