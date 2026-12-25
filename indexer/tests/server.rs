#![allow(clippy::unwrap_used)]

use axum::Router;
use axum::routing::get;
use soroscan_indexer::server::{Limits, serve};
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::time::{sleep, timeout};

const LIMITS: Limits = Limits {
  connections: 3,
  header: Duration::from_millis(300),
  age: Duration::from_millis(600),
  drain: Duration::from_millis(600),
};

async fn start(limits: Limits) -> SocketAddr {
  let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
  let address = listener.local_addr().unwrap();
  let slow = || async {
    sleep(Duration::from_millis(900)).await;
    "done"
  };
  let routes = Router::new()
    .route("/", get(|| async { "ok" }))
    .route("/slow", get(slow))
    .route("/large", get(|| async { vec![0_u8; 32 << 20] }));
  tokio::spawn(serve(listener, routes, limits));
  address
}

async fn ask(address: SocketAddr, request: &str) -> TcpStream {
  let socket = TcpSocket::new_v4().unwrap();
  socket.set_recv_buffer_size(4096).unwrap();
  let mut stream = socket.connect(address).await.unwrap();
  stream.write_all(request.as_bytes()).await.unwrap();
  stream
}

// everything the server sends until it closes; a reset counts as closed
async fn rest(stream: &mut TcpStream) -> Vec<u8> {
  let mut out = Vec::new();
  let read = stream.read_to_end(&mut out);
  let _ = timeout(Duration::from_secs(5), read).await.unwrap();
  out
}

#[tokio::test]
async fn a_half_sent_request_ends_long_before_the_connection_is_old() {
  let age = Duration::from_secs(60);
  let address = start(Limits { age, ..LIMITS }).await;
  let mut half = ask(address, "GET / HTTP/1.1\r\nHost: x\r\nX-A: ").await;
  rest(&mut half).await;
}

#[tokio::test]
async fn an_idle_connection_ends() {
  let address = start(LIMITS).await;
  let mut idle = ask(address, "GET / HTTP/1.1\r\nHost: x\r\n\r\n").await;
  assert!(rest(&mut idle).await.ends_with(b"ok"));
}

#[tokio::test]
async fn finishes_a_request_that_is_running_when_the_connection_gets_old() {
  let address = start(LIMITS).await;
  let mut stream = ask(address, "GET /slow HTTP/1.1\r\nHost: x\r\n\r\n").await;
  assert!(rest(&mut stream).await.ends_with(b"done"));
}

#[tokio::test]
async fn clients_that_never_read_do_not_keep_others_out() {
  let address = start(LIMITS).await;
  let mut stuck = Vec::new();
  for _ in 0..LIMITS.connections {
    stuck.push(ask(address, "GET /large HTTP/1.1\r\nHost: x\r\n\r\n").await);
  }
  sleep(Duration::from_millis(100)).await;
  let begin = Instant::now();
  let mut next = ask(
    address,
    "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
  )
  .await;
  assert!(rest(&mut next).await.ends_with(b"ok"));
  let waited = begin.elapsed();
  assert!(waited > Duration::from_millis(500), "the limit let it in");
  assert!(waited < Duration::from_secs(3), "{waited:?}");
}
