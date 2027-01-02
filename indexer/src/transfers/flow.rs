use std::collections::hash_map::Entry;
use std::ops::ControlFlow;
use std::time::Instant;

use foldhash::HashMap;
use foldhash::HashMapExt;

use crate::error::{Error, Result};
use crate::history::model::Token;
use crate::transfers::list::{Line, Side, Traded};
use crate::transfers::store::Index;
use crate::transfers::transfer::{Moment, Way};

/// An answer is built from at most so many lines, both sides together.
pub const MOST_LINES: usize = 2_000_000;
const PAGE: usize = 4096;

/// Which transfers of an address count.
#[derive(Debug, Clone, Copy)]
pub struct Span {
  pub party: u32,
  /// The first moment that counts.
  pub from: Moment,
  /// The first one that no longer does.
  pub before: Moment,
  /// Which end is read when there are too many.
  pub is_oldest_first: bool,
  pub most: usize,
  /// When nobody waits for it any more.
  pub in_time: Instant,
}

/// Money that an address gave or got. Both sides are the address itself when
/// it traded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Flow {
  pub moment: Moment,
  pub from: u32,
  pub to: u32,
  pub sent: Traded,
  pub received: Traded,
  pub way: Way,
  /// Whether it is what a whole contract call came to.
  pub is_joined: bool,
}

impl Flow {
  fn of(side: Side, line: &Line) -> Self {
    let own = Traded {
      token: line.token,
      amount: line.amount,
    };
    let there = line.traded.unwrap_or(own);
    let ((from, sent), (to, received)) = match side {
      Side::Sent => ((line.party, own), (line.other, there)),
      Side::Received => ((line.other, there), (line.party, own)),
    };
    Self {
      moment: line.moment,
      from,
      to,
      sent,
      received,
      way: line.way,
      is_joined: false,
    }
  }

  /// What the address on this side had of it, and who had what on the other.
  pub fn seen_from(&self, side: Side) -> (Traded, u32, Traded) {
    match side {
      Side::Sent => (self.sent, self.to, self.received),
      Side::Received => (self.received, self.from, self.sent),
    }
  }

  pub fn is_of(&self, side: Side, party: u32) -> bool {
    match side {
      Side::Sent => self.from == party,
      Side::Received => self.to == party,
    }
  }
}

// the lines of one side in the order of time, or against it
struct Walk<'a> {
  index: &'a Index,
  side: Side,
  span: Span,
  at: Moment,
  page: std::vec::IntoIter<Line>,
  next: Option<Line>,
}

impl<'a> Walk<'a> {
  fn start(index: &'a Index, side: Side, span: Span) -> Result<Self> {
    let at = if span.is_oldest_first {
      just_before(span.from)
    } else {
      span.before
    };
    let mut walk = Self {
      index,
      side,
      span,
      at,
      page: Vec::new().into_iter(),
      next: None,
    };
    walk.advance()?;
    Ok(walk)
  }

  // ends, because each page starts behind the last line of the one before it
  fn advance(&mut self) -> Result<Option<Line>> {
    let line = self.next.take();
    if self.page.len() == 0 {
      let Span {
        party,
        is_oldest_first,
        ..
      } = self.span;
      if Instant::now() >= self.span.in_time {
        return Err(Error::TooLate);
      }
      let page = if is_oldest_first {
        self.index.after(self.side, party, self.at, PAGE)?
      } else {
        self.index.before(self.side, party, self.at, PAGE)?
      };
      if let Some(last) = page.last() {
        self.at = last.moment;
      }
      self.page = page.into_iter();
    }
    let is_in_span = |line: &Line| (self.span.from..self.span.before).contains(&line.moment);
    self.next = self.page.next().filter(is_in_span);
    Ok(line)
  }
}

// `after` leaves out the moment itself
fn just_before(moment: Moment) -> Moment {
  let Moment {
    ledger,
    place,
    operation,
    event,
  } = moment;
  let last = Moment::END;
  if let Some(event) = event.checked_sub(1) {
    Moment { event, ..moment }
  } else if let Some(operation) = operation.checked_sub(1) {
    Moment {
      ledger,
      place,
      operation,
      ..last
    }
  } else if let Some(place) = place.checked_sub(1) {
    Moment {
      ledger,
      place,
      ..last
    }
  } else if let Some(ledger) = ledger.checked_sub(1) {
    Moment { ledger, ..last }
  } else {
    Moment::START
  }
}

// which tokens are contracts of their own
struct Tokens<'a> {
  index: &'a Index,
  are_contracts: HashMap<u32, bool>,
}

impl Tokens<'_> {
  fn is_contract(&mut self, number: u32) -> Result<bool> {
    Ok(match self.are_contracts.entry(number) {
      Entry::Occupied(known) => *known.get(),
      Entry::Vacant(free) => *free.insert(match self.index.names.token(number)? {
        Token::Contract(_) => true,
        Token::Native | Token::Credit4 { .. } | Token::Credit12 { .. } => false,
      }),
    })
  }
}

/// Shows every flow of a span, and returns whether all of it was read. Left
/// out is money that came from nobody or went there, what an address sent itself
/// without a trade, and less than nothing, which some contracts tell of.
///
/// A contract call that took one token and gave another is one trade, as the
/// address sees it.
pub fn flows(
  index: &Index,
  span: Span,
  mut show: impl FnMut(&Flow) -> ControlFlow<()>,
) -> Result<bool> {
  let mut tokens = Tokens {
    index,
    are_contracts: HashMap::new(),
  };
  let mut sent = Walk::start(index, Side::Sent, span)?;
  let mut received = Walk::start(index, Side::Received, span)?;
  let mut operation: Vec<Flow> = Vec::new();
  let mut left = span.most;
  loop {
    let is_sent_next = match (&sent.next, &received.next) {
      (Some(sent), Some(received)) => {
        (sent.moment <= received.moment) == span.is_oldest_first || sent.moment == received.moment
      }
      (next, _) => next.is_some(),
    };
    let (side, walk) = if is_sent_next {
      (Side::Sent, &mut sent)
    } else {
      (Side::Received, &mut received)
    };
    let line = walk.advance()?;
    let is_new = match (&line, operation.first()) {
      (Some(line), Some(first)) => !line.moment.is_in_operation(&first.moment),
      (None, _) => true,
      (Some(_), None) => false,
    };
    if is_new {
      for flow in joined(&mut operation, span.party, &mut tokens)? {
        if show(&flow).is_break() {
          return Ok(false);
        }
      }
      // an operation is never cut in two
      if left == 0 && line.is_some() {
        return Ok(false);
      }
    }
    let Some(line) = line else {
      return Ok(true);
    };
    left = left.saturating_sub(1);
    // what an address sent itself stands in both lists
    if side == Side::Received && line.other == line.party {
      continue;
    }
    let flow = Flow::of(side, &line);
    if flow.sent.amount >= 0 && flow.received.amount >= 0 {
      operation.push(flow);
    }
  }
}

// empties the operation
fn joined(operation: &mut Vec<Flow>, party: u32, tokens: &mut Tokens<'_>) -> Result<Vec<Flow>> {
  let is_call = operation.len() > 1 && operation.iter().all(|flow| is_of_a_call(flow.way));
  let trade = if is_call {
    trade_in(operation, party, tokens)?
  } else {
    None
  };
  let flows = operation.drain(..);
  let flows = match trade {
    Some(trade) => vec![trade],
    None => flows
      .filter(|flow| flow.from > 0 && flow.to > 0)
      .filter(|flow| flow.from != flow.to || flow.sent != flow.received)
      .collect(),
  };
  Ok(flows)
}

// only a call has events of its own choice; what it issues or destroys counts
fn is_of_a_call(way: Way) -> bool {
  match way {
    Way::Contract | Way::Issued | Way::Destroyed => true,
    Way::Payment
    | Way::PathPayment
    | Way::CreateAccount
    | Way::AccountMerge
    | Way::Claim
    | Way::Pool
    | Way::Other
    | Way::Trade => false,
  }
}

fn trade_in(operation: &[Flow], party: u32, tokens: &mut Tokens<'_>) -> Result<Option<Flow>> {
  let mut sums: Vec<Traded> = Vec::new();
  let mut add = |token: u32, amount: i128| match sums.iter_mut().find(|sum| sum.token == token) {
    Some(sum) => sum.amount = sum.amount.saturating_add(amount),
    None => sums.push(Traded { token, amount }),
  };
  for flow in operation {
    if flow.from == party {
      add(flow.sent.token, flow.sent.amount.saturating_neg());
    }
    if flow.to == party {
      add(flow.received.token, flow.received.amount);
    }
  }
  sums.retain(|sum| sum.amount != 0);
  let (given, got) = match sums.as_slice() {
    [given, got] if given.amount < 0 && got.amount > 0 => (*given, *got),
    [got, given] if given.amount < 0 && got.amount > 0 => (*given, *got),
    _ => return Ok(None),
  };
  // how many digits such a token has is not known here
  if tokens.is_contract(given.token)? || tokens.is_contract(got.token)? {
    return Ok(None);
  }
  // the last of them, from whichever end they were read
  let last = operation.iter().map(|flow| flow.moment).max();
  Ok(last.map(|moment| Flow {
    moment,
    from: party,
    to: party,
    sent: Traded {
      token: given.token,
      amount: given.amount.saturating_neg(),
    },
    received: got,
    way: Way::Trade,
    is_joined: true,
  }))
}

/// What went between an address and another one, as one pair of tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Party {
  pub address: u32,
  /// What the money was on the other side.
  pub token: u32,
  /// What the address itself gave or got.
  pub amount: i128,
  pub other_amount: i128,
  pub count: u64,
  pub oldest: Moment,
  pub newest: Moment,
  /// False when the sum is too large for a number, which a contract can claim.
  pub is_exact: bool,
}

/// How often an address gave a token and how often it got it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Use {
  pub token: u32,
  pub sent: u64,
  pub received: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Parties {
  /// The largest amount first.
  pub all: Vec<Party>,
  pub total: i128,
  pub count: u64,
  pub is_exact: bool,
}

impl Parties {
  pub fn none() -> Self {
    Self {
      all: Vec::new(),
      total: 0,
      count: 0,
      is_exact: true,
    }
  }
}

// side, own token, other address, its token
type Key = (Side, u32, u32, u32);

/// Everybody an address paid or was paid by.
pub struct Sums {
  party: u32,
  of: HashMap<Key, Party>,
  pub count: u64,
  pub oldest: Option<Moment>,
  pub newest: Option<Moment>,
}

impl Sums {
  pub fn new(party: u32) -> Self {
    Self {
      party,
      of: HashMap::new(),
      count: 0,
      oldest: None,
      newest: None,
    }
  }

  pub fn add(&mut self, flow: &Flow) {
    let moment = flow.moment;
    self.count = self.count.saturating_add(1);
    self.oldest = Some(self.oldest.map_or(moment, |oldest| oldest.min(moment)));
    self.newest = self.newest.max(Some(moment));
    for side in Side::BOTH {
      if !flow.is_of(side, self.party) {
        continue;
      }
      let (own, address, other) = flow.seen_from(side);
      let key = (side, own.token, address, other.token);
      let party = self.of.entry(key).or_insert(Party {
        address,
        token: other.token,
        amount: 0,
        other_amount: 0,
        count: 0,
        oldest: moment,
        newest: moment,
        is_exact: true,
      });
      let amount = party.amount.checked_add(own.amount);
      let other_amount = party.other_amount.checked_add(other.amount);
      party.is_exact &= amount.is_some() && other_amount.is_some();
      party.amount = amount.unwrap_or(i128::MAX);
      party.other_amount = other_amount.unwrap_or(i128::MAX);
      party.count = party.count.saturating_add(1);
      party.oldest = party.oldest.min(moment);
      party.newest = party.newest.max(moment);
    }
  }

  /// How many sums there are, which is what they cost.
  pub fn sum_count(&self) -> usize {
    self.of.len()
  }

  /// The token it gave most often first: anybody can flood an address with
  /// tiny payments, but nobody can make it pay.
  pub fn uses(&self) -> Vec<Use> {
    let mut uses: HashMap<u32, Use> = HashMap::new();
    for ((side, token, ..), party) in &self.of {
      let known = uses.entry(*token).or_insert(Use {
        token: *token,
        sent: 0,
        received: 0,
      });
      let count = match side {
        Side::Sent => &mut known.sent,
        Side::Received => &mut known.received,
      };
      *count = count.saturating_add(party.count);
    }
    let mut uses: Vec<Use> = uses.into_values().collect();
    uses.sort_by_key(|it| (std::cmp::Reverse((it.sent, it.received)), it.token));
    uses
  }

  pub fn parties(&self, side: Side, token: u32) -> Parties {
    let of_token = self.of.iter();
    let of_token = of_token.filter(|((at, own, ..), _)| *at == side && *own == token);
    let mut all: Vec<Party> = of_token.map(|(_, party)| *party).collect();
    all.sort_by_key(|it| (std::cmp::Reverse(it.amount), it.address, it.token));
    let total = all
      .iter()
      .try_fold(0, |sum: i128, it| sum.checked_add(it.amount));
    Parties {
      is_exact: total.is_some() && all.iter().all(|it| it.is_exact),
      total: total.unwrap_or(i128::MAX),
      count: all
        .iter()
        .fold(0, |sum: u64, it| sum.saturating_add(it.count)),
      all,
    }
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::model::Address;
  use crate::transfers::sample::{FIRST, PARTIES, built, party, some_transfers, transfer};
  use crate::transfers::transfer::{Money, Transfer};
  use proptest::prelude::*;
  use std::collections::BTreeMap;

  const LAST: u32 = FIRST + 11;

  fn soon() -> Instant {
    Instant::now() + std::time::Duration::from_secs(60)
  }

  fn credit(letter: u8) -> Token {
    Token::Credit4 {
      code: [letter, 0, 0, 0],
      issuer: [9; 32],
    }
  }

  // side, own token, other address, its token
  type Named = (&'static str, Vec<u8>, String, Vec<u8>);

  // the slow way: all transfers of an operation at once, from the ones put in
  fn by_hand(
    transfers: &[Transfer],
    of: Address,
    from: Moment,
    before: Moment,
  ) -> BTreeMap<Named, (i128, i128, u64)> {
    let mut operations: BTreeMap<(u32, u32, u32), Vec<Transfer>> = BTreeMap::new();
    for it in transfers
      .iter()
      .filter(|it| it.sent.amount >= 0 && it.received.amount >= 0)
    {
      let is_his = it.from == Some(of) || it.to == Some(of);
      if is_his && it.moment >= from && it.moment < before {
        let Moment {
          ledger,
          place,
          operation,
          ..
        } = it.moment;
        operations
          .entry((ledger, place, operation))
          .or_default()
          .push(*it);
      }
    }
    let mut sums = BTreeMap::new();
    for mut operation in operations.into_values() {
      let mut net: BTreeMap<Vec<u8>, (Token, i128)> = BTreeMap::new();
      for it in &operation {
        if it.from == Some(of) {
          net
            .entry(it.sent.token.name())
            .or_insert((it.sent.token, 0))
            .1 -= it.sent.amount;
        }
        if it.to == Some(of) {
          net
            .entry(it.received.token.name())
            .or_insert((it.received.token, 0))
            .1 += it.received.amount;
        }
      }
      let moved: Vec<(Token, i128)> = net.into_values().filter(|(_, sum)| *sum != 0).collect();
      let given: Vec<_> = moved.iter().filter(|(_, sum)| *sum < 0).collect();
      let got: Vec<_> = moved.iter().filter(|(_, sum)| *sum > 0).collect();
      let is_call = operation
        .iter()
        .all(|it| it.way == Way::Contract || it.way == Way::Destroyed);
      if operation.len() > 1
        && is_call
        && given.len() == 1
        && got.len() == 1
        && moved
          .iter()
          .all(|(token, _)| !matches!(token, Token::Contract(_)))
      {
        operation = vec![Transfer {
          from: Some(of),
          to: Some(of),
          sent: Money {
            token: given[0].0,
            amount: -given[0].1,
          },
          received: Money {
            token: got[0].0,
            amount: got[0].1,
          },
          ..operation[0]
        }];
      }
      for it in operation {
        let (Some(from), Some(to)) = (it.from, it.to) else {
          continue;
        };
        let mut add = |side, own: Money, other: Address, there: Money| {
          let key = (
            side,
            own.token.name(),
            other.to_string(),
            there.token.name(),
          );
          let sum: &mut (i128, i128, u64) = sums.entry(key).or_default();
          *sum = (sum.0 + own.amount, sum.1 + there.amount, sum.2 + 1);
        };
        if from == of {
          add("sent", it.sent, to, it.received);
        }
        if to == of {
          add("received", it.received, from, it.sent);
        }
      }
    }
    sums
  }

  fn read(index: &Index, span: Span) -> (Sums, bool) {
    let mut sums = Sums::new(span.party);
    let is_complete = flows(index, span, |flow| {
      sums.add(flow);
      ControlFlow::Continue(())
    });
    (sums, is_complete.unwrap())
  }

  fn named(index: &Index, sums: &Sums) -> BTreeMap<Named, (i128, i128, u64)> {
    let mut all = BTreeMap::new();
    for usage in sums.uses() {
      for (side, name) in [(Side::Sent, "sent"), (Side::Received, "received")] {
        for it in sums.parties(side, usage.token).all {
          let address = index.names.address(it.address).unwrap().unwrap();
          let token = |number| index.names.token(number).unwrap().name();
          let key = (
            name,
            token(usage.token),
            address.to_string(),
            token(it.token),
          );
          assert!(
            all
              .insert(key, (it.amount, it.other_amount, it.count))
              .is_none()
          );
        }
      }
    }
    all
  }

  // small amounts of tokens that can be traded, many of them in calls
  fn calls() -> impl Strategy<Value = Vec<Transfer>> {
    let ways = prop::collection::vec((any::<bool>(), 0..3u8, 1..40i128), 120);
    (some_transfers(), ways).prop_map(|(mut transfers, ways)| {
      for (it, (is_call, letter, amount)) in transfers.iter_mut().zip(ways) {
        if is_call {
          let token = if letter == 0 {
            Token::Native
          } else {
            credit(letter)
          };
          let money = Money { token, amount };
          if it.way != Way::Destroyed {
            it.way = Way::Contract;
          }
          (it.sent, it.received) = (money, money);
        } else {
          it.sent.amount %= 1000;
          it.received.amount %= 1000;
        }
      }
      transfers.retain(|it| it.from != it.to || it.sent != it.received);
      transfers
    })
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn sums_are_those_made_by_hand(
      transfers in calls(),
      each in 1..13usize,
      start in FIRST..=LAST,
      length in 0..13u32,
      is_whole: bool,
    ) {
      let folder = Folder::create();
      let index = built(&folder, &transfers, LAST, each);
      let (from, before) = if is_whole {
        (Moment::START, Moment::END)
      } else {
        (Moment::before(start), Moment::before(start + length))
      };
      for address in (0..PARTIES).map(party) {
        let Some(number) = index.names.number(&address).unwrap() else {
          continue;
        };
        let wanted = by_hand(&transfers, address, from, before);
        let mut ways = Vec::new();
        for is_oldest_first in [true, false] {
          let span = Span { party: number, from, before, is_oldest_first, most: MOST_LINES, in_time: soon() };
          let (sums, is_complete) = read(&index, span);
          prop_assert!(is_complete);
          prop_assert_eq!(&named(&index, &sums), &wanted);
          let mut found = Vec::new();
          flows(&index, span, |flow| {
            found.push(*flow);
            ControlFlow::Continue(())
          }).unwrap();
          found.sort_by_key(|flow| flow.moment);
          ways.push(found);
        }
        // the same flows at the same moments from both ends
        prop_assert_eq!(&ways[0], &ways[1]);
      }
    }
  }

  #[test]
  fn lists_of_many_pages_lose_nothing() {
    let count = 10_000u32;
    let transfers: Vec<Transfer> = (0..count)
      .map(|number| {
        let (from, to) = if number % 3 == 0 { (1, 0) } else { (0, 1) };
        transfer(
          FIRST + number / 1000,
          number % 1000,
          from,
          to,
          number.into(),
        )
      })
      .collect();
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 5);
    let party = index.names.number(&party(0)).unwrap().unwrap();
    for is_oldest_first in [true, false] {
      let mut span = Span {
        party,
        from: Moment::START,
        before: Moment::END,
        is_oldest_first,
        most: MOST_LINES,
        in_time: soon(),
      };
      let (sums, is_complete) = read(&index, span);
      assert!(is_complete);
      assert_eq!(sums.count, u64::from(count));
      let all =
        [Side::Sent, Side::Received].map(|side| sums.parties(side, sums.uses()[0].token).total);
      assert_eq!(all[0] + all[1], (0..i128::from(count)).sum::<i128>());

      // too many: the far end is left out, and that is said
      span.most = 100;
      let (sums, is_complete) = read(&index, span);
      assert!(!is_complete);
      assert_eq!(sums.count, 100);
      let end = if is_oldest_first {
        sums.oldest
      } else {
        sums.newest
      };
      let wanted = if is_oldest_first {
        transfers[0]
      } else {
        transfers[9999]
      };
      assert_eq!(end, Some(wanted.moment));
      span.most = count.try_into().unwrap();
      assert!(read(&index, span).1);
    }
  }

  #[test]
  fn a_sum_that_no_number_holds_says_so() {
    let huge = |place| transfer(FIRST, place, 0, 1, i128::MAX);
    let folder = Folder::create();
    let index = built(
      &folder,
      &[huge(0), huge(1), transfer(FIRST, 2, 0, 1, -5)],
      LAST,
      12,
    );
    let party = index.names.number(&party(0)).unwrap().unwrap();
    let span = Span {
      party,
      from: Moment::START,
      before: Moment::END,
      is_oldest_first: true,
      most: MOST_LINES,
      in_time: soon(),
    };
    let (sums, _) = read(&index, span);
    let parties = sums.parties(Side::Sent, sums.uses()[0].token);
    assert_eq!((parties.count, parties.is_exact), (2, false));
    assert!(matches!(
      flows(
        &index,
        Span {
          in_time: Instant::now(),
          ..span
        },
        |_| { ControlFlow::Continue(()) }
      ),
      Err(Error::TooLate)
    ));
  }
}
