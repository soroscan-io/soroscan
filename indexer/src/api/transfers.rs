use std::collections::{HashMap, HashSet};
use std::ops::ControlFlow;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::middleware::from_fn;
use axum::response::Response;
use axum::routing::get;
use jiff::Timestamp;
use reqwest::{Client, Url};
use serde::Serialize;
use stellar_strkey::Strkey;
use tokio::sync::{Semaphore, watch};
use tokio::task::spawn_blocking;
use tokio::time::{sleep, timeout};

use crate::api::history::{Covered, in_time, parse_address, text};
use crate::api::{MAX_LIMIT, failed, given, parse_limit, refuse, reply};
use crate::error::{Error, Result};
use crate::extract::moment;
use crate::history::model::Address;
use crate::pages::list::List;
use crate::remote::client;
use crate::transfers::flow::{Flow, MOST_LINES, Parties, Span, Sums, flows};
use crate::transfers::list::{Line, Side, Traded};
use crate::transfers::store::Index;
use crate::transfers::trail::{Arrived, Reach, Sum, Trail, follow};
use crate::transfers::transfer::{Moment, Money, Transfer};

// more at once would only wait for each other and for the disk
const READERS: usize = 4;
const PATIENCE: Duration = Duration::from_secs(5);

// shorter than the patience of whoever waits for the answer, so that no reader
// works for nobody
const LONGEST: Duration = Duration::from_secs(20);

const BETWEEN_LISTS: Duration = Duration::from_secs(60 * 60);
const AFTER_A_FAILURE: Duration = Duration::from_secs(60);

/// Who sent money to whom, and where it went from there.
pub struct Transfers {
  index: Arc<Index>,
  /// None until the list was read once.
  exchanges: watch::Sender<Option<Arc<HashSet<Address>>>>,
  readers: Arc<Semaphore>,
  client: Client,
}

impl Transfers {
  pub fn new(index: Index) -> Result<Self> {
    Ok(Self {
      index: Arc::new(index),
      exchanges: watch::Sender::default(),
      readers: Arc::new(Semaphore::new(READERS)),
      client: client(PATIENCE)?,
    })
  }

  /// Reads the public list of names again and again. Nothing is followed until
  /// it was read once, and a trail goes through an exchange that it does not
  /// name. Runs until the caller drops it.
  pub async fn keep_names(&self, list: &Url) {
    loop {
      let pause = match List::fetch(&self.client, list).await {
        Ok(list) => {
          self
            .exchanges
            .send_replace(Some(Arc::new(exchanges_of(&list))));
          BETWEEN_LISTS
        }
        Err(error) => {
          eprintln!("api: {error}");
          AFTER_A_FAILURE
        }
      };
      sleep(pause).await;
    }
  }
}

fn exchanges_of(list: &List) -> HashSet<Address> {
  let named = list
    .names
    .iter()
    .filter(|(_, name)| name.kind == "exchange");
  named
    .filter_map(|(address, _)| parse_address(address))
    .collect()
}

const NO_NAMES: &str = "the list of exchanges was not read yet";
const WRONG_MOMENT: &str = "a transfer is named LEDGER-PLACE-OPERATION-EVENT";

type Served = State<Arc<Transfers>>;

pub fn routes(transfers: Arc<Transfers>) -> Router {
  Router::new()
    .route("/accounts/{address}/transfers", get(transfers_of))
    .route("/accounts/{address}/trail", get(trail_of))
    .route("/accounts/{address}/flow", get(flow_of))
    .route("/accounts/{address}/flow/payments", get(payments_of))
    .route("/accounts/{address}/flow/ends", get(whole_of))
    .layer(from_fn(in_time))
    .with_state(transfers)
}

// None stands for what the index does not have
async fn answer<T: Serialize + Send + 'static>(
  transfers: &Transfers,
  what: &str,
  read: impl FnOnce(&Index, Instant) -> Result<Option<T>> + Send + 'static,
) -> Response {
  let place = Arc::clone(&transfers.readers).acquire_owned();
  let Ok(Ok(place)) = timeout(PATIENCE, place).await else {
    return refuse(
      StatusCode::SERVICE_UNAVAILABLE,
      "too many questions at once",
    );
  };
  let index = Arc::clone(&transfers.index);
  let answer = spawn_blocking(move || {
    let _place = place;
    let now = Instant::now();
    let in_time = now.checked_add(LONGEST).unwrap_or(now);
    let last_ledger = index.last_ledger();
    let answer = read(&index, in_time)?.map(|answer| {
      Ok(Covered {
        first_ledger: index.first_ledger(),
        last_ledger,
        last_closed_at: moment(index.close_time(last_ledger)?)?,
        answer,
      })
    });
    answer.transpose()
  });
  match answer.await.map_err(Error::from).flatten() {
    Ok(Some(answer)) => reply(StatusCode::OK, &answer),
    Ok(None) => refuse(StatusCode::NOT_FOUND, "no such transfer in these ledgers"),
    Err(error) => failed(what, &error),
  }
}

#[derive(Serialize)]
struct TransferOut {
  id: String,
  /// As Horizon counts operations, so that both can be joined.
  operation_id: String,
  closed_at: Timestamp,
  way: &'static str,
  #[serde(skip_serializing_if = "Option::is_none")]
  from: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  to: Option<String>,
  token: String,
  amount: String,
  /// What arrived, if it was traded on the way.
  #[serde(skip_serializing_if = "Option::is_none")]
  received: Option<MoneyOut>,
}

#[derive(Serialize)]
struct MoneyOut {
  token: String,
  amount: String,
}

impl From<Money> for MoneyOut {
  fn from(money: Money) -> Self {
    Self {
      token: text(&money.token.name()),
      amount: money.amount.to_string(),
    }
  }
}

impl TransferOut {
  fn new(index: &Index, transfer: &Transfer) -> Result<Self> {
    let MoneyOut { token, amount } = transfer.sent.into();
    let is_traded = transfer.received != transfer.sent;
    let show = |address: Option<Address>| address.map(|address| address.to_string());
    Ok(Self {
      id: transfer.moment.to_string(),
      operation_id: operation_id(&transfer.moment).to_string(),
      closed_at: moment(index.close_time(transfer.moment.ledger)?)?,
      way: transfer.way.name(),
      from: show(transfer.from),
      to: show(transfer.to),
      token,
      amount,
      received: is_traded.then(|| transfer.received.into()),
    })
  }
}

// both places count from 1 there
fn operation_id(moment: &Moment) -> u64 {
  let place = u64::from(moment.place).saturating_add(1) << 12;
  (u64::from(moment.ledger) << 32) | place | u64::from(moment.operation).saturating_add(1)
}

struct Part {
  /// None for both.
  side: Option<Side>,
  is_ascending: bool,
  cursor: Moment,
  limit: usize,
}

fn parse_part(params: &HashMap<String, String>) -> std::result::Result<Part, &'static str> {
  let side = match given(params, "side").map(String::as_str) {
    None => None,
    Some("sent") => Some(Side::Sent),
    Some("received") => Some(Side::Received),
    Some(_) => return Err("side must be sent or received"),
  };
  let is_ascending = match given(params, "order").map(String::as_str) {
    None | Some("desc") => false,
    Some("asc") => true,
    Some(_) => return Err("order must be asc or desc"),
  };
  let cursor = given(params, "cursor").map(|raw| raw.parse().map_err(|()| WRONG_MOMENT));
  let start = if is_ascending {
    Moment::START
  } else {
    Moment::END
  };
  Ok(Part {
    side,
    is_ascending,
    cursor: cursor.transpose()?.unwrap_or(start),
    limit: parse_limit(params)?,
  })
}

#[derive(Serialize)]
struct TransfersOut {
  transfers: Vec<TransferOut>,
  #[serde(skip_serializing_if = "Option::is_none")]
  next: Option<String>,
}

fn page(index: &Index, address: &Address, part: &Part) -> Result<TransfersOut> {
  let mut found: Vec<(Side, Line)> = Vec::new();
  let one_more = part.limit.saturating_add(1);
  if let Some(number) = index.names.number(address)? {
    let sides = Side::BOTH.into_iter();
    for side in sides.filter(|side| part.side.is_none_or(|wanted| wanted == *side)) {
      let lines = if part.is_ascending {
        index.after(side, number, part.cursor, one_more)?
      } else {
        index.before(side, number, part.cursor, one_more)?
      };
      // what an address traded itself stands in both lists
      let is_twice =
        |line: &Line| part.side.is_none() && side == Side::Received && line.other == line.party;
      let lines = lines.into_iter().filter(|line| !is_twice(line));
      found.extend(lines.map(|line| (side, line)));
    }
  }
  found.sort_by_key(|(_, line)| line.moment);
  if !part.is_ascending {
    found.reverse();
  }
  let has_more = found.len() > part.limit;
  found.truncate(part.limit);
  let last = found.last().filter(|_| has_more);
  let transfers = found.iter().map(|(side, line)| {
    let transfer = index.names.transfer(*side, line)?;
    TransferOut::new(index, &transfer)
  });
  Ok(TransfersOut {
    next: last.map(|(_, line)| line.moment.to_string()),
    transfers: transfers.collect::<Result<_>>()?,
  })
}

async fn transfers_of(
  State(transfers): Served,
  Path(raw): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let Some(address) = parse_address(&raw) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid address");
  };
  let part = match parse_part(&params) {
    Ok(part) => part,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let read = move |index: &Index, _| page(index, &address, &part).map(Some);
  answer(&transfers, &format!("transfers of {raw}"), read).await
}

#[derive(Serialize)]
struct TrailOut {
  start: TransferOut,
  /// False when the way went on after the last step that was followed.
  is_complete: bool,
  /// How many transfers passed the money on, and the first of them.
  step_count: usize,
  steps: Vec<StepOut>,
  /// At how many ends the money is, and the largest of them.
  end_count: usize,
  ends: Vec<EndOut>,
}

#[derive(Serialize)]
struct StepOut {
  #[serde(flatten)]
  transfer: TransferOut,
  /// How much of it was this money.
  part: String,
  /// The same as a part of the sum at the start.
  share: String,
  hop: u32,
}

#[derive(Serialize)]
struct EndOut {
  #[serde(skip_serializing_if = "Option::is_none")]
  address: Option<String>,
  token: String,
  amount: String,
  /// The same as a part of the sum at the start. All of them add up to it.
  share: String,
  reason: &'static str,
}

// the first transfer that the address got at this moment, or in this
// operation when the moment names no event
struct Start {
  address: Address,
  from: Moment,
  event: Option<u32>,
  token: Option<String>,
}

fn parse_start(raw: &str) -> Option<(Moment, Option<u32>)> {
  if let Ok(moment) = raw.parse::<Moment>() {
    return Some((moment, Some(moment.event)));
  }
  let moment = format!("{raw}-0").parse().ok()?;
  Some((moment, None))
}

fn received(index: &Index, start: &Start) -> Result<Option<(Line, Transfer)>> {
  let Some(number) = index.names.number(&start.address)? else {
    return Ok(None);
  };
  // `before` leaves out the moment itself, so it starts one event later
  let end = Moment {
    event: start
      .event
      .map_or(u32::MAX, |event| event.saturating_add(1)),
    ..start.from
  };
  let mut found = None;
  let mut before = end;
  while let Some(line) = index.before(Side::Received, number, before, 1)?.pop() {
    let is_there = line.moment.is_in_operation(&start.from)
      && start.event.is_none_or(|event| event == line.moment.event);
    if !is_there {
      break;
    }
    let transfer = index.names.transfer(Side::Received, &line)?;
    let token = text(&transfer.received.token.name());
    if start.token.as_ref().is_none_or(|wanted| *wanted == token) {
      found = Some((line, transfer));
    }
    before = line.moment;
  }
  Ok(found)
}

fn trail(
  index: &Index,
  start: &Start,
  exchanges: &HashSet<Address>,
  limit: usize,
  in_time: Instant,
) -> Result<Option<TrailOut>> {
  let Some((line, transfer)) = received(index, start)? else {
    return Ok(None);
  };
  let is_exchange = |address: &Address| exchanges.contains(address);
  let arrived = Arrived::from(&line);
  let mut trail = follow(index, &arrived, Reach::default(), &is_exchange, in_time)?;
  let steps = trail.steps.iter().take(limit).map(|step| {
    let transfer = index.names.transfer(Side::Sent, &step.line)?;
    Ok(StepOut {
      transfer: TransferOut::new(index, &transfer)?,
      part: step.part.to_string(),
      share: step.share.to_string(),
      hop: step.hop,
    })
  });
  Ok(Some(TrailOut {
    start: TransferOut::new(index, &transfer)?,
    is_complete: trail.is_complete(),
    step_count: trail.steps.len(),
    steps: steps.collect::<Result<_>>()?,
    end_count: trail.rests.len(),
    ends: ends_of(index, &mut trail, limit)?,
  }))
}

// the largest ones
fn ends_of(index: &Index, trail: &mut Trail, limit: usize) -> Result<Vec<EndOut>> {
  trail
    .rests
    .sort_by_key(|rest| std::cmp::Reverse(rest.share));
  let ends = trail.rests.iter().take(limit).map(|rest| {
    let address = index.names.address(rest.holder)?;
    Ok(EndOut {
      address: address.map(|address| address.to_string()),
      token: text(&index.names.token(rest.token)?.name()),
      amount: rest.amount.to_string(),
      share: rest.share.to_string(),
      reason: rest.end.name(),
    })
  });
  ends.collect()
}

async fn trail_of(
  State(transfers): Served,
  Path(raw): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let Some(address) = parse_address(&raw) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid address");
  };
  let Some((from, event)) = given(&params, "from").and_then(|raw| parse_start(raw)) else {
    return refuse(StatusCode::BAD_REQUEST, WRONG_MOMENT);
  };
  let limit = match parse_limit(&params) {
    Ok(limit) => limit,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let start = Start {
    address,
    from,
    event,
    token: given(&params, "token").cloned(),
  };
  let Some(exchanges) = transfers.exchanges.borrow().clone() else {
    return refuse(StatusCode::SERVICE_UNAVAILABLE, NO_NAMES);
  };
  let read = move |index: &Index, in_time| trail(index, &start, &exchanges, limit, in_time);
  answer(&transfers, &format!("trail of {raw}"), read).await
}

// more of them than anybody looks at, and few enough to send
const MOST_PARTIES: usize = 100;
const MOST_PAYMENTS: usize = 50;
// anybody can send an address as many tokens as he likes
const MOST_TOKENS: usize = 200;
const MOST_SUMS: usize = 300_000;

const WRONG_OPERATION: &str = "an operation is named LEDGER-PLACE-OPERATION";

#[derive(Serialize)]
struct Mark {
  operation_id: String,
  closed_at: Timestamp,
}

impl Mark {
  fn new(index: &Index, at: &Moment) -> Result<Self> {
    Ok(Self {
      operation_id: operation_id(at).to_string(),
      closed_at: moment(index.close_time(at.ledger)?)?,
    })
  }
}

#[derive(Serialize)]
struct FlowOut {
  first_closed_at: Timestamp,
  /// The one asked for, or the one this address gave most often.
  #[serde(skip_serializing_if = "Option::is_none")]
  token: Option<String>,
  /// How many it moved, and the most used of them first.
  token_count: usize,
  tokens: Vec<String>,
  /// False when there were too many to read all of them, or when a contract
  /// claims sums that no number holds.
  is_complete: bool,
  count: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  oldest: Option<Mark>,
  #[serde(skip_serializing_if = "Option::is_none")]
  newest: Option<Mark>,
  sent: PartiesOut,
  received: PartiesOut,
}

#[derive(Serialize, Default)]
struct PartiesOut {
  total: String,
  count: u64,
  party_count: usize,
  /// The largest of them.
  parties: Vec<PartyOut>,
}

#[derive(Serialize)]
struct PartyOut {
  address: String,
  /// What the money was on the other side.
  token: String,
  amount: String,
  other_amount: String,
  count: u64,
  oldest: Mark,
  newest: Mark,
}

impl PartiesOut {
  fn new(index: &Index, found: &Parties) -> Result<Self> {
    let parties = found.all.iter().take(MOST_PARTIES).map(|party| {
      Ok(PartyOut {
        address: name_of(index, party.address)?,
        token: text(&index.names.token(party.token)?.name()),
        amount: party.amount.to_string(),
        other_amount: party.other_amount.to_string(),
        count: party.count,
        oldest: Mark::new(index, &party.oldest)?,
        newest: Mark::new(index, &party.newest)?,
      })
    });
    Ok(Self {
      total: found.total.to_string(),
      count: found.count,
      party_count: found.all.len(),
      parties: parties.collect::<Result<_>>()?,
    })
  }
}

fn name_of(index: &Index, number: u32) -> Result<String> {
  let address = index.names.address(number)?;
  let address = address.ok_or_else(|| Error::Unexpected("a flow has nobody in it".to_owned()))?;
  Ok(address.to_string())
}

// which part of the past is asked for. Without a start the newest counts most,
// and after a payment that is followed the oldest
struct Past {
  from: Moment,
  before: Moment,
  is_oldest_first: bool,
}

fn parse_past(params: &HashMap<String, String>) -> std::result::Result<Past, &'static str> {
  let read = |name| {
    let operation = given(params, name).map(|raw| format!("{raw}-0").parse::<Moment>());
    operation.transpose().map_err(|()| WRONG_OPERATION)
  };
  let from = read("from")?;
  Ok(Past {
    from: from.unwrap_or(Moment::START),
    before: read("before")?.unwrap_or(Moment::END),
    is_oldest_first: from.is_some(),
  })
}

impl Past {
  fn of(&self, party: u32, in_time: Instant) -> Span {
    Span {
      party,
      from: self.from,
      before: self.before,
      is_oldest_first: self.is_oldest_first,
      most: MOST_LINES,
      in_time,
    }
  }
}

fn flow_from(
  index: &Index,
  address: &Address,
  past: &Past,
  token: Option<String>,
  in_time: Instant,
) -> Result<FlowOut> {
  let number = index.names.number(address)?;
  let mut sums = Sums::new(number.unwrap_or(0));
  let mut is_complete = true;
  if let Some(number) = number {
    is_complete = flows(index, past.of(number, in_time), |flow| {
      sums.add(flow);
      if sums.sum_count() < MOST_SUMS {
        ControlFlow::Continue(())
      } else {
        ControlFlow::Break(())
      }
    })?;
  }
  let mut tokens = Vec::new();
  let mut chosen = None;
  let uses = sums.uses();
  for usage in &uses {
    if tokens.len() >= MOST_TOKENS && chosen.is_some() {
      break;
    }
    let name = text(&index.names.token(usage.token)?.name());
    if token.as_ref().unwrap_or(&name) == &name && chosen.is_none() {
      chosen = Some(usage.token);
    }
    if tokens.len() < MOST_TOKENS {
      tokens.push(name);
    }
  }
  let [sent, received] = Side::BOTH.map(|side| {
    let found = chosen.map(|token| sums.parties(side, token));
    found.unwrap_or_else(Parties::none)
  });
  let mark = |at: Option<Moment>| at.map(|at| Mark::new(index, &at)).transpose();
  Ok(FlowOut {
    first_closed_at: moment(index.close_time(index.first_ledger())?)?,
    sent: PartiesOut::new(index, &sent)?,
    received: PartiesOut::new(index, &received)?,
    token: token.or_else(|| tokens.first().cloned()),
    token_count: uses.len(),
    tokens,
    is_complete: is_complete && sent.is_exact && received.is_exact,
    count: sums.count,
    oldest: mark(sums.oldest)?,
    newest: mark(sums.newest)?,
  })
}

async fn flow_of(
  State(transfers): Served,
  Path(raw): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let Some(address) = parse_address(&raw) else {
    return refuse(StatusCode::BAD_REQUEST, "invalid address");
  };
  let past = match parse_past(&params) {
    Ok(past) => past,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let token = given(&params, "token").cloned();
  let read =
    move |index: &Index, in_time| flow_from(index, &address, &past, token, in_time).map(Some);
  answer(&transfers, &format!("flow of {raw}"), read).await
}

/// One card of a flow: everything between two addresses in a pair of tokens.
struct Between {
  address: Address,
  side: Side,
  token: String,
  other: String,
  other_token: String,
}

#[derive(Serialize)]
struct PaymentsOut {
  /// The newest first.
  payments: Vec<PaymentOut>,
  /// False when some of the newest can be missing.
  is_complete: bool,
}

#[derive(Serialize)]
struct PaymentOut {
  #[serde(flatten)]
  at: Mark,
  sent: MoneyOut,
  received: MoneyOut,
}

impl PaymentOut {
  fn new(index: &Index, flow: &Flow) -> Result<Self> {
    let money = |Traded { token, amount }| {
      Ok::<_, Error>(MoneyOut {
        token: text(&index.names.token(token)?.name()),
        amount: amount.to_string(),
      })
    };
    Ok(Self {
      at: Mark::new(index, &flow.moment)?,
      sent: money(flow.sent)?,
      received: money(flow.received)?,
    })
  }
}

impl Between {
  /// Shows the flows of this card.
  fn each(
    &self,
    index: &Index,
    span: impl Fn(u32) -> Span,
    mut show: impl FnMut(&Flow) -> ControlFlow<()>,
  ) -> Result<bool> {
    let other = parse_address(&self.other).or_else(|| parse_pool(&self.other));
    let other = other.map(|other| index.names.number(&other)).transpose()?;
    let (Some(party), Some(other)) = (index.names.number(&self.address)?, other.flatten()) else {
      return Ok(true);
    };
    let mut names: HashMap<u32, String> = HashMap::new();
    let mut is_named = |token: u32, wanted: &str| -> Result<bool> {
      if let Some(name) = names.get(&token) {
        return Ok(name == wanted);
      }
      let name = text(&index.names.token(token)?.name());
      let is_wanted = name == wanted;
      names.insert(token, name);
      Ok(is_wanted)
    };
    let mut failure = None;
    let is_complete = flows(index, span(party), |flow| {
      let (own, address, there) = flow.seen_from(self.side);
      if !flow.is_of(self.side, party) || address != other {
        return ControlFlow::Continue(());
      }
      let is_own = is_named(own.token, &self.token);
      let is_wanted =
        is_own.and_then(|is_own| Ok(is_own && is_named(there.token, &self.other_token)?));
      match is_wanted {
        Ok(true) => show(flow),
        Ok(false) => ControlFlow::Continue(()),
        Err(error) => {
          failure = Some(error);
          ControlFlow::Break(())
        }
      }
    })?;
    match failure {
      Some(error) => Err(error),
      None => Ok(is_complete),
    }
  }
}

fn payments(
  index: &Index,
  between: &Between,
  past: &Past,
  in_time: Instant,
) -> Result<PaymentsOut> {
  let mut newest: Vec<Flow> = Vec::new();
  let span = |party| Span {
    is_oldest_first: false,
    ..past.of(party, in_time)
  };
  let is_read = between.each(index, span, |flow| {
    newest.push(*flow);
    if newest.len() < MOST_PAYMENTS {
      ControlFlow::Continue(())
    } else {
      ControlFlow::Break(())
    }
  })?;
  let payments = newest.iter().map(|flow| PaymentOut::new(index, flow));
  Ok(PaymentsOut {
    is_complete: is_read || newest.len() == MOST_PAYMENTS,
    payments: payments.collect::<Result<_>>()?,
  })
}

// many payments have more steps between them than one
const STEPS_OF_MANY: usize = 100_000;
const MOST_FOLLOWED: usize = 200_000;

/// Where everything that went to another address is now.
#[derive(Serialize)]
struct WholeOut {
  amount: String,
  count: usize,
  #[serde(skip_serializing_if = "Option::is_none")]
  oldest: Option<Mark>,
  #[serde(skip_serializing_if = "Option::is_none")]
  newest: Option<Mark>,
  is_complete: bool,
  step_count: usize,
  end_count: usize,
  ends: Vec<EndOut>,
}

fn whole(
  index: &Index,
  between: &Between,
  past: &Past,
  exchanges: &HashSet<Address>,
  in_time: Instant,
) -> Result<Option<WholeOut>> {
  let mut arrived: Option<Arrived> = None;
  let mut total: Option<i128> = Some(0);
  let is_read = between.each(
    index,
    |party| past.of(party, in_time),
    |flow| {
      let (_, holder, money) = flow.seen_from(between.side);
      let arrived = arrived.get_or_insert_with(|| Arrived {
        holder,
        token: money.token,
        sums: Vec::new(),
      });
      arrived.sums.push(Sum {
        moment: flow.moment,
        amount: money.amount,
        way: flow.way,
        is_joined: flow.is_joined,
      });
      total = total.and_then(|total| total.checked_add(money.amount));
      if arrived.sums.len() < MOST_FOLLOWED {
        ControlFlow::Continue(())
      } else {
        ControlFlow::Break(())
      }
    },
  )?;
  let Some(arrived) = arrived else {
    return Ok(None);
  };
  let reach = Reach {
    steps: STEPS_OF_MANY,
    ..Reach::default()
  };
  let is_exchange = |address: &Address| exchanges.contains(address);
  let mut trail = follow(index, &arrived, reach, &is_exchange, in_time)?;
  let moments = || arrived.sums.iter().map(|sum| &sum.moment);
  let mark = |at: Option<&Moment>| at.map(|at| Mark::new(index, at)).transpose();
  Ok(Some(WholeOut {
    amount: total.unwrap_or(i128::MAX).to_string(),
    count: arrived.sums.len(),
    oldest: mark(moments().min())?,
    newest: mark(moments().max())?,
    is_complete: is_read && total.is_some() && trail.is_complete(),
    step_count: trail.steps.len(),
    end_count: trail.rests.len(),
    ends: ends_of(index, &mut trail, MAX_LIMIT)?,
  }))
}

fn parse_pool(raw: &str) -> Option<Address> {
  let Ok(Strkey::LiquidityPool(pool)) = Strkey::from_string(raw) else {
    return None;
  };
  Some(Address::Pool(pool.0))
}

fn parse_card(
  raw: &str,
  params: &HashMap<String, String>,
) -> std::result::Result<(Between, Past), &'static str> {
  let address = parse_address(raw).ok_or("invalid address")?;
  let side = match given(params, "side").map(String::as_str) {
    Some("sent") => Side::Sent,
    Some("received") => Side::Received,
    Some(_) | None => return Err("side must be sent or received"),
  };
  let name = |name| given(params, name).cloned();
  let (Some(token), Some(other)) = (name("token"), name("with")) else {
    return Err("token and with have to be named");
  };
  if parse_address(&other)
    .or_else(|| parse_pool(&other))
    .is_none()
  {
    return Err("with is no address");
  }
  let between = Between {
    address,
    side,
    other,
    other_token: name("with_token").unwrap_or_else(|| token.clone()),
    token,
  };
  Ok((between, parse_past(params)?))
}

async fn payments_of(
  State(transfers): Served,
  Path(raw): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let (between, past) = match parse_card(&raw, &params) {
    Ok(card) => card,
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let read = move |index: &Index, in_time| payments(index, &between, &past, in_time).map(Some);
  answer(&transfers, &format!("payments of {raw}"), read).await
}

async fn whole_of(
  State(transfers): Served,
  Path(raw): Path<String>,
  Query(params): Query<HashMap<String, String>>,
) -> Response {
  let (between, past) = match parse_card(&raw, &params) {
    Ok((between, past)) if between.side == Side::Sent => (between, past),
    Ok(_) => {
      return refuse(
        StatusCode::BAD_REQUEST,
        "only what was sent can be followed",
      );
    }
    Err(message) => return refuse(StatusCode::BAD_REQUEST, message),
  };
  let Some(exchanges) = transfers.exchanges.borrow().clone() else {
    return refuse(StatusCode::SERVICE_UNAVAILABLE, NO_NAMES);
  };
  let read = move |index: &Index, in_time| whole(index, &between, &past, &exchanges, in_time);
  answer(&transfers, &format!("ends of {raw}"), read).await
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::transfers::sample::{FIRST, built, money, party, token, transfer};
  use axum::body::{Body, to_bytes};
  use axum::http::Request;
  use serde_json::{Value, json};
  use tower::ServiceExt;

  const LAST: u32 = FIRST + 11;

  async fn ask(routes: &Router, path: &str) -> (StatusCode, Value) {
    let request = Request::get(path).body(Body::empty()).unwrap();
    let response = routes.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
  }

  // the index is built in a thread without a runtime
  async fn site(transfers: Vec<Transfer>) -> Router {
    let transfers = unnamed(transfers).await;
    transfers.exchanges.send_replace(Some(Arc::default()));
    routes(Arc::new(transfers))
  }

  async fn unnamed(transfers: Vec<Transfer>) -> Transfers {
    let index = spawn_blocking(move || built(&Folder::create(), &transfers, LAST, 5));
    Transfers::new(index.await.unwrap()).unwrap()
  }

  fn some() -> Vec<Transfer> {
    vec![
      transfer(FIRST, 0, 0, 1, 10),
      Transfer {
        moment: Moment {
          event: 1,
          ..transfer(FIRST, 0, 0, 1, 10).moment
        },
        sent: money(1, 99),
        received: money(1, 99),
        ..transfer(FIRST, 0, 0, 1, 99)
      },
      transfer(FIRST + 1, 2, 1, 2, 7),
      transfer(FIRST + 7, 0, 2, 1, 1),
    ]
  }

  #[tokio::test]
  async fn a_page_names_both_sides_and_the_next_page() {
    let routes = site(some()).await;
    let path = format!("/accounts/{}/transfers", party(1));
    let (status, body) = ask(&routes, &format!("{path}?order=asc&limit=3")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["first_ledger"], FIRST);
    assert_eq!(body["last_ledger"], LAST);
    assert_eq!(body["next"], "101-2-0-0");
    let expected = json!({
      "id": "101-2-0-0",
      "operation_id": ((101u64 << 32) + (3 << 12) + 1).to_string(),
      "closed_at": "2023-11-14T22:21:45Z",
      "way": "payment",
      "from": party(1).to_string(),
      "to": party(2).to_string(),
      "token": "XLM",
      "amount": "7",
    });
    assert_eq!(body["transfers"][2], expected);
    let (_, rest) = ask(
      &routes,
      &format!("{path}?order=asc&limit=3&cursor=101-2-0-0"),
    )
    .await;
    assert_eq!(rest["transfers"].as_array().unwrap().len(), 1);
    assert_eq!(rest["next"], Value::Null);
    let (_, newest) = ask(&routes, &format!("{path}?limit=1")).await;
    assert_eq!(newest["transfers"][0], rest["transfers"][0]);
    let (_, sent) = ask(&routes, &format!("{path}?side=sent")).await;
    assert_eq!(sent["transfers"], json!([expected]));
    let (status, nobody) = ask(&routes, &format!("/accounts/{}/transfers", party(3))).await;
    assert_eq!((status, &nobody["transfers"]), (StatusCode::OK, &json!([])));
  }

  #[tokio::test]
  async fn a_trail_tells_all_ends() {
    let routes = site(some()).await;
    let path = format!("/accounts/{}/trail", party(1));
    let (status, body) = ask(&routes, &format!("{path}?from=100-0-0")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["start"]["id"], "100-0-0-0");
    assert_eq!(body["is_complete"], true);
    assert_eq!(
      (&body["step_count"], &body["end_count"]),
      (&json!(2), &json!(2))
    );
    assert_eq!(body["steps"][1]["part"], "1");
    assert_eq!(body["steps"][1]["hop"], 2);
    let ends = json!([
      {"address": party(2).to_string(), "token": "XLM", "amount": "6", "share": "6", "reason": "kept"},
      {"address": party(1).to_string(), "token": "XLM", "amount": "4", "share": "4", "reason": "kept"},
    ]);
    assert_eq!(body["ends"], ends);
    let (_, short) = ask(&routes, &format!("{path}?from=100-0-0&limit=1")).await;
    assert_eq!(short["ends"].as_array().unwrap().len(), 1);
    assert_eq!(short["end_count"], 2);
    let other = text(&token(1).name());
    let asked = [
      format!("{path}?from=100-0-0&token={other}"),
      format!("{path}?from=100-0-0-1"),
    ];
    for asked in asked {
      let (_, body) = ask(&routes, &asked).await;
      assert_eq!(body["start"]["token"], other);
      assert_eq!(body["ends"][0]["amount"], "99");
    }
    for missing in ["100-0-0-2", "100-0-1", "101-2-0", "9-0-0"] {
      let (status, _) = ask(&routes, &format!("{path}?from={missing}")).await;
      assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");
    }
  }

  #[tokio::test]
  async fn questions_that_make_no_sense_are_refused() {
    let routes = site(some()).await;
    let account = party(1);
    for path in [
      "/accounts/GABC/transfers".to_owned(),
      "/accounts/GABC/trail?from=100-0-0".to_owned(),
      format!("/accounts/{account}/trail"),
      format!("/accounts/{account}/trail?from=100"),
      format!("/accounts/{account}/trail?from=100-0-0&limit=51"),
      format!("/accounts/{account}/transfers?side=up"),
      format!("/accounts/{account}/transfers?order=up"),
      format!("/accounts/{account}/transfers?cursor=100-0"),
      format!("/accounts/{account}/transfers?limit=0"),
      format!("/accounts/{account}/flow/ends?side=sent&token=XLM&with=GABC"),
    ] {
      assert_eq!(
        ask(&routes, &path).await.0,
        StatusCode::BAD_REQUEST,
        "{path}"
      );
    }
  }

  #[tokio::test]
  async fn traded_money_is_told_as_both() {
    let traded = Transfer {
      received: money(1, 300),
      ..transfer(FIRST + 1, 0, 1, 2, 10)
    };
    let routes = site(vec![transfer(FIRST, 0, 0, 1, 10), traded]).await;
    let other = text(&token(1).name());
    let (_, list) = ask(&routes, &format!("/accounts/{}/transfers", party(2))).await;
    let transfer = &list["transfers"][0];
    assert_eq!(
      (&transfer["token"], &transfer["amount"]),
      (&json!("XLM"), &json!("10"))
    );
    assert_eq!(
      transfer["received"],
      json!({"token": other, "amount": "300"})
    );
    let path = format!("/accounts/{}/trail?from=100-0-0", party(1));
    let (_, trail) = ask(&routes, &path).await;
    let end = json!([{
      "address": party(2).to_string(),
      "token": other,
      "amount": "300",
      "share": "10",
      "reason": "kept",
    }]);
    assert_eq!(trail["ends"], end);
  }

  #[tokio::test]
  async fn a_flow_adds_up_everything_between_two() {
    let routes = site(some()).await;
    let path = format!("/accounts/{}/flow", party(1));
    let (status, body) = ask(&routes, &path).await;
    assert_eq!(status, StatusCode::OK);
    let other = text(&token(1).name());
    assert_eq!(body["token"], "XLM");
    assert_eq!(body["tokens"], json!(["XLM", other]));
    assert_eq!(
      (&body["count"], &body["is_complete"]),
      (&json!(4), &json!(true))
    );
    assert_eq!(body["sent"]["total"], "7");
    assert_eq!(
      (&body["received"]["total"], &body["received"]["party_count"]),
      (&json!("11"), &json!(2))
    );
    let first = &body["received"]["parties"][0];
    assert_eq!(
      (&first["address"], &first["amount"], &first["count"]),
      (&json!(party(0).to_string()), &json!("10"), &json!(1))
    );
    assert_eq!(
      first["oldest"]["operation_id"],
      ((100u64 << 32) + (1 << 12) + 1).to_string()
    );
    assert_eq!(body["newest"]["closed_at"], "2023-11-14T22:22:15Z");

    let (_, body) = ask(&routes, &format!("{path}?token={other}")).await;
    assert_eq!(
      (&body["token"], &body["received"]["total"]),
      (&json!(other), &json!("99"))
    );
    // the start itself counts, the end does not
    let (_, body) = ask(&routes, &format!("{path}?from=101-2-0&before=107-0-0")).await;
    assert_eq!(
      (&body["count"], &body["received"]["party_count"]),
      (&json!(1), &json!(0))
    );
    let (_, body) = ask(&routes, &format!("/accounts/{}/flow", party(3))).await;
    assert_eq!(
      (&body["count"], &body["tokens"], &body["token"]),
      (&json!(0), &json!([]), &Value::Null)
    );
  }

  #[tokio::test]
  async fn the_payments_between_two_come_newest_first() {
    let many: Vec<Transfer> = (0..60)
      .map(|place| transfer(FIRST, place, 0, 1, place.into()))
      .collect();
    let routes = site(many).await;
    let path = format!(
      "/accounts/{}/flow/payments?side=received&token=XLM&with={}",
      party(1),
      party(0)
    );
    for (asked, newest) in [
      (String::new(), "59"),
      ("&from=100-3-0".to_owned(), "59"),
      ("&before=100-55-0".to_owned(), "54"),
    ] {
      let (status, body) = ask(&routes, &format!("{path}{asked}")).await;
      assert_eq!(status, StatusCode::OK);
      let found = body["payments"].as_array().unwrap();
      assert_eq!(
        (found.len(), &found[0]["sent"]["amount"]),
        (50, &json!(newest)),
        "{asked}"
      );
    }
    let (_, none) = ask(&routes, &path.replace("received", "sent")).await;
    assert_eq!(none["payments"], json!([]));
    for wrong in [
      "/flow/payments?side=up",
      "/flow/payments?side=sent",
      "/flow?from=1",
      "/flow?before=1-1",
    ] {
      let (status, _) = ask(&routes, &format!("/accounts/{}{wrong}", party(1))).await;
      assert_eq!(status, StatusCode::BAD_REQUEST, "{wrong}");
    }
  }

  #[tokio::test]
  async fn everything_that_went_to_somebody_is_followed_together() {
    let transfers = vec![
      transfer(FIRST, 0, 0, 1, 10),
      transfer(FIRST + 1, 0, 1, 2, 4),
      transfer(FIRST + 2, 0, 0, 1, 5),
      transfer(FIRST + 2, 1, 3, 1, 100),
      transfer(FIRST + 3, 0, 1, 2, 9),
    ];
    let routes = site(transfers).await;
    let path = format!(
      "/accounts/{}/flow/ends?side=sent&token=XLM&with={}",
      party(0),
      party(1)
    );
    let (status, body) = ask(&routes, &path).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
      (&body["amount"], &body["count"], &body["step_count"]),
      (&json!("15"), &json!(2), &json!(2))
    );
    let ends = json!([
      {"address": party(2).to_string(), "token": "XLM", "amount": "13", "share": "13", "reason": "kept"},
      {"address": party(1).to_string(), "token": "XLM", "amount": "2", "share": "2", "reason": "kept"},
    ]);
    assert_eq!(body["ends"], ends);
    // only what was sent later than the first payment
    let (_, later) = ask(&routes, &format!("{path}&from=101-0-0")).await;
    assert_eq!(later["amount"], "5");
    let (status, _) = ask(&routes, &format!("{path}&from=103-0-0")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = ask(&routes, &path.replace("sent", "received")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
  }

  #[tokio::test]
  async fn a_trade_stands_once_in_a_page_of_any_length() {
    let traded = Transfer {
      way: crate::transfers::transfer::Way::Trade,
      received: money(1, 300),
      ..transfer(FIRST, 0, 1, 1, 10)
    };
    let routes = site(vec![
      traded,
      transfer(FIRST + 1, 0, 1, 2, 7),
      traded_at(traded, FIRST + 2),
    ])
    .await;
    let ids = |body: &Value| {
      let found = body["transfers"].as_array().unwrap().iter();
      found
        .map(|it| it["id"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>()
    };
    let wanted = ["100-0-0-0", "101-0-0-0", "102-0-0-0"];
    for limit in 1..=4 {
      let path = format!("/accounts/{}/transfers?order=asc&limit={limit}", party(1));
      let (mut all, mut cursor) = (Vec::new(), String::new());
      loop {
        let (_, body) = ask(&routes, &format!("{path}{cursor}")).await;
        all.extend(ids(&body));
        let Some(next) = body["next"].as_str() else {
          break;
        };
        cursor = format!("&cursor={next}");
      }
      assert_eq!(all, wanted, "{limit}");
    }
    let path = format!("/accounts/{}/transfers?side=received", party(1));
    assert_eq!(ids(&ask(&routes, &path).await.1).len(), 2);
  }

  fn traded_at(it: Transfer, ledger: u32) -> Transfer {
    Transfer {
      moment: Moment {
        ledger,
        ..it.moment
      },
      ..it
    }
  }

  #[tokio::test]
  async fn money_that_its_issuer_got_back_goes_nowhere() {
    let back = Transfer {
      way: crate::transfers::transfer::Way::Destroyed,
      ..transfer(FIRST, 0, 0, 1, 10)
    };
    let routes = site(vec![back, transfer(FIRST + 1, 0, 1, 2, 6)]).await;
    let ends = json!([{"token": "XLM", "amount": "10", "share": "10", "reason": "destroyed"}]);
    for path in [
      format!("/accounts/{}/trail?from=100-0-0", party(1)),
      format!(
        "/accounts/{}/flow/ends?side=sent&token=XLM&with={}",
        party(0),
        party(1)
      ),
    ] {
      assert_eq!(ask(&routes, &path).await.1["ends"], ends, "{path}");
    }
  }

  #[tokio::test]
  async fn a_swap_has_the_same_ends_from_both_sides_of_the_past() {
    let call = |event, from, to, money| Transfer {
      moment: Moment {
        event,
        ..transfer(FIRST, 0, 0, 0, 0).moment
      },
      way: crate::transfers::transfer::Way::Contract,
      from: Some(party(from)),
      to: Some(party(to)),
      sent: money,
      received: money,
    };
    let dollar = Money {
      token: crate::history::model::Token::Credit4 {
        code: *b"USD\0",
        issuer: [9; 32],
      },
      amount: 8,
    };
    let fee = Money {
      amount: 1,
      ..dollar
    };
    let routes = site(vec![
      call(0, 0, 4, money(0, 10)),
      call(1, 4, 0, dollar),
      call(2, 0, 3, fee),
    ])
    .await;
    let own = party(0);
    let path = format!("/accounts/{own}/flow/ends?side=sent&token=XLM&with={own}");
    let name = text(&dollar.token.name());
    let path = format!("{path}&with_token={name}");
    let ends = json!([{
      "address": own.to_string(), "token": name, "amount": "7", "share": "7", "reason": "kept",
    }]);
    for from in ["", "&from=100-0-0"] {
      assert_eq!(ask(&routes, &format!("{path}{from}")).await.1["ends"], ends);
    }
  }

  #[tokio::test]
  async fn nothing_is_followed_before_the_exchanges_are_known() {
    let routes = routes(Arc::new(unnamed(some()).await));
    let account = party(1);
    for (path, status) in [
      (
        "trail?from=100-0-0".to_owned(),
        StatusCode::SERVICE_UNAVAILABLE,
      ),
      (
        format!("flow/ends?side=sent&token=XLM&with={}", party(2)),
        StatusCode::SERVICE_UNAVAILABLE,
      ),
      ("flow".to_owned(), StatusCode::OK),
    ] {
      let (found, _) = ask(&routes, &format!("/accounts/{account}/{path}")).await;
      assert_eq!(found, status, "{path}");
    }
  }

  #[tokio::test]
  async fn a_flood_of_tokens_is_counted_and_cut() {
    let mut transfers: Vec<Transfer> = (0..250u32)
      .map(|place| {
        let token = crate::history::model::Token::Contract([u8::try_from(place).unwrap(); 32]);
        let sent = Money { token, amount: 1 };
        Transfer {
          sent,
          received: sent,
          ..transfer(FIRST, place, 0, 1, 1)
        }
      })
      .collect();
    let last = text(&transfers[249].sent.token.name());
    transfers.push(transfer(FIRST + 1, 0, 1, 0, 1));
    let routes = site(transfers).await;
    let path = format!("/accounts/{}/flow", party(1));
    let (_, body) = ask(&routes, &path).await;
    assert_eq!(
      (&body["token_count"], &body["token"]),
      (&json!(251), &json!("XLM"))
    );
    assert_eq!(body["tokens"].as_array().unwrap().len(), MOST_TOKENS);
    // one that is not among those is found all the same
    let (_, body) = ask(&routes, &format!("{path}?token={last}")).await;
    assert_eq!(body["received"]["total"], "1");
  }

  #[test]
  fn only_what_the_list_calls_an_exchange_is_one() {
    let (exchange, other) = (party(1).to_string(), party(2).to_string());
    let source = "https://names.example/proof";
    let list = json!({
      "names": [
        {"address": exchange, "name": "Big", "kind": "exchange", "source": source},
        {"address": other, "name": "Small", "kind": "wallet", "source": source},
      ],
      "reports": [],
      "projects": [],
    });
    let base = Url::parse("https://names.example/").unwrap();
    let list = List::read(list.to_string().as_bytes(), &base).unwrap();
    assert_eq!(exchanges_of(&list), HashSet::from([party(1)]));
  }
}
