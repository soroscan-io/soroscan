use axum::Router;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use deadpool_postgres::Pool;

use crate::api::{counted, failed, refuse};
use crate::post_quantum::report::report;

pub(super) fn routes(pool: Pool) -> Router {
  Router::new()
    .route("/post-quantum", get(post_quantum))
    .with_state(pool)
}

async fn post_quantum(State(pool): State<Pool>) -> Response {
  match report(&pool).await {
    Ok(Some(report)) => counted(&report),
    Ok(None) => refuse(StatusCode::SERVICE_UNAVAILABLE, "nothing indexed yet"),
    Err(error) => failed("post-quantum", &error),
  }
}
