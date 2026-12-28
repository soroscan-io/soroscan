use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use hyper::server::conn::http1;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::time::{sleep, timeout};

const ACCEPT_BACKOFF: Duration = Duration::from_secs(1);

/// What one client can hold on to. Without a bound, a client that stops
/// sending or reading keeps its connection and its response in memory.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
  pub connections: usize,
  pub header: Duration,
  /// After this a connection takes no further request.
  pub age: Duration,
  /// Time left for the request that is running at that moment.
  pub drain: Duration,
}

impl Default for Limits {
  fn default() -> Self {
    Self {
      connections: 256,
      header: Duration::from_secs(10),
      age: Duration::from_secs(30),
      drain: Duration::from_secs(30), // longer than any query may run
    }
  }
}

/// Serves until the caller drops it.
pub async fn serve(listener: TcpListener, routes: Router, limits: Limits) {
  let slots = Arc::new(Semaphore::new(limits.connections));
  loop {
    let slot = Arc::clone(&slots).acquire_owned().await;
    match listener.accept().await {
      Ok((stream, _)) => {
        let routes = routes.clone();
        tokio::spawn(async move {
          let _slot = slot;
          serve_one(stream, routes, limits).await;
        });
      }
      Err(error) => {
        eprintln!("server: accept: {error}");
        sleep(ACCEPT_BACKOFF).await;
      }
    }
  }
}

async fn serve_one(stream: TcpStream, routes: Router, limits: Limits) {
  let _ = stream.set_nodelay(true); // only a matter of speed
  let connection = http1::Builder::new()
    .timer(TokioTimer::new())
    .header_read_timeout(limits.header)
    .serve_connection(TokioIo::new(stream), TowerToHyperService::new(routes));
  tokio::pin!(connection);
  tokio::select! {
    _ = connection.as_mut() => return, // clients leave in many ways, none of them ours to fix
    () = sleep(limits.age) => connection.as_mut().graceful_shutdown(),
  }
  let _ = timeout(limits.drain, connection).await;
}
