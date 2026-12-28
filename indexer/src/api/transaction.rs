use std::sync::Arc;

use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::middleware::from_fn;
use axum::response::Response;
use axum::routing::get;
use serde_json::json;

use crate::api::history::in_time;
use crate::api::{parse_hash, refuse, reply};
use crate::error::Error;
use crate::transaction::find::{NoAnswer, Transactions};
use crate::transaction::testnet::Testnet;

pub fn routes(transactions: Arc<Transactions>) -> Router {
  Router::new()
    .route("/transactions/{hash}", get(transaction))
    .layer(from_fn(in_time))
    .with_state(transactions)
}

/// The same for the test network, below a path of its own.
pub fn testnet_routes(testnet: Arc<Testnet>) -> Router {
  Router::new()
    .route("/testnet/transactions/{hash}", get(testnet_transaction))
    .layer(from_fn(in_time))
    .with_state(testnet)
}

async fn testnet_transaction(
  State(testnet): State<Arc<Testnet>>,
  Path(hash): Path<String>,
) -> Response {
  match testnet.transactions().await {
    Ok(transactions) => answer(&transactions, &hash).await,
    Err(error) => unreadable(&hash, &error),
  }
}

async fn transaction(
  State(transactions): State<Arc<Transactions>>,
  Path(hash): Path<String>,
) -> Response {
  answer(&transactions, &hash).await
}

async fn answer(transactions: &Transactions, hash: &str) -> Response {
  let Some(wanted) = parse_hash(hash) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid transaction hash");
  };
  match transactions.answer(wanted).await {
    Ok(answer) => reply(StatusCode::OK, &answer),
    // whoever asks has to know how far back the search went
    Err(NoAnswer::Nowhere { first_ledger }) => {
      let body = json!({
        "error": "no transaction has this hash",
        "first_ledger": first_ledger,
      });
      reply(StatusCode::NOT_FOUND, &body)
    }
    Err(NoAnswer::TooNew) => refuse(
      StatusCode::SERVICE_UNAVAILABLE,
      "its ledger is not in the archive yet",
    ),
    Err(NoAnswer::Failed(error)) => unreadable(hash, &error),
  }
}

fn unreadable(hash: &str, error: &Error) -> Response {
  eprintln!("api: transaction {hash}: {error}");
  refuse(
    StatusCode::SERVICE_UNAVAILABLE,
    "the transaction cannot be read",
  )
}
