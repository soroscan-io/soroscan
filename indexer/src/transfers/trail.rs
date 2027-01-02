use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, VecDeque};
use std::time::Instant;

use foldhash::HashMap;
use foldhash::HashMapExt;
use foldhash::HashSet;

use crate::error::{Error, Result};
use crate::history::model::Address;
use crate::transfers::list::{Line, Side};
use crate::transfers::store::Index;
use crate::transfers::transfer::{Moment, Way};

/// Whoever sends so many transfers after the money came is a service, and what
/// it pays out is no longer this money.
const BUSY: usize = 4096;
const MOST_HOPS: u32 = 60;
const MOST_STEPS: usize = 2000;
/// Lines that a trail reads and keeps, which is what it costs.
const MOST_LINES: usize = 1_000_000;
// what a contract sends in one transaction is less than this, as a rule
const AT_ONCE: usize = 32;

/// How far a trail goes.
#[derive(Debug, Clone, Copy)]
pub struct Reach {
  pub steps: usize,
  pub hops: u32,
  pub busy: usize,
  pub lines: usize,
}

impl Default for Reach {
  fn default() -> Self {
    Self {
      steps: MOST_STEPS,
      hops: MOST_HOPS,
      busy: BUSY,
      lines: MOST_LINES,
    }
  }
}

/// Why a part of the money is not followed further.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum End {
  /// Not spent until the last ledger of the index.
  Kept,
  /// A contract or pool has it, which mixes the money of its users.
  Pooled,
  Busy,
  /// An exchange has it, which keeps the money of its customers together.
  Exchange,
  /// Burned, or paid back to its issuer.
  Destroyed,
  /// The trail was long enough.
  Limit,
}

impl End {
  pub fn name(self) -> &'static str {
    match self {
      Self::Kept => "kept",
      Self::Pooled => "pooled",
      Self::Busy => "busy",
      Self::Exchange => "exchange",
      Self::Destroyed => "destroyed",
      Self::Limit => "limit",
    }
  }
}

/// A transfer that passed some of the money on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Step {
  /// As the sender sees it.
  pub line: Line,
  /// How much of it was this money.
  pub part: i128,
  /// The same as a part of the sum at the start.
  pub share: i128,
  /// 1 for what its first receiver sent, by the shortest way.
  pub hop: u32,
}

/// Money that stayed somewhere. Nobody has it once it is destroyed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rest {
  pub holder: u32,
  pub token: u32,
  pub amount: i128,
  /// The same as a part of the sum at the start.
  pub share: i128,
  pub end: End,
}

/// Where a sum went. The shares of all rests add up to it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Trail {
  /// In the order of time.
  pub steps: Vec<Step>,
  pub rests: Vec<Rest>,
}

impl Trail {
  pub fn is_complete(&self) -> bool {
    self.rests.iter().all(|rest| rest.end != End::Limit)
  }

  // the money can come to a transfer, and to its end, in several parts
  fn merge(&mut self) {
    self.steps.sort_by_key(|step| step.line.moment);
    self.steps.dedup_by(|next, kept| {
      let is_same = next.line == kept.line;
      if is_same {
        kept.part = kept.part.saturating_add(next.part);
        kept.share = kept.share.saturating_add(next.share);
        kept.hop = kept.hop.min(next.hop);
      }
      is_same
    });
    self
      .rests
      .sort_by_key(|rest| (rest.holder, rest.token, rest.end));
    self.rests.dedup_by(|next, kept| {
      let is_same = (next.holder, next.token, next.end) == (kept.holder, kept.token, kept.end);
      if is_same {
        kept.amount = kept.amount.saturating_add(next.amount);
        kept.share = kept.share.saturating_add(next.share);
      }
      is_same
    });
  }
}

// money on its way, known by when it came, to whom, and as what
type Place = (Moment, u32, u32);

#[derive(Debug, Clone, Copy)]
struct Parcel {
  moment: Moment,
  holder: u32,
  token: u32,
  amount: i128,
  share: i128,
  hop: u32,
}

/// Parcels by the time they came. What comes with the same transfer is one.
#[derive(Default)]
struct Waiting(BTreeMap<Place, Parcel>);

impl Waiting {
  fn add(&mut self, parcel: Parcel) {
    let place = (parcel.moment, parcel.holder, parcel.token);
    let known = self.0.entry(place).or_insert(Parcel {
      amount: 0,
      share: 0,
      ..parcel
    });
    known.amount = known.amount.saturating_add(parcel.amount);
    known.share = known.share.saturating_add(parcel.share);
    known.hop = known.hop.min(parcel.hop);
  }
}

impl Parcel {
  fn rest(&self, end: End) -> Rest {
    Rest {
      holder: self.holder,
      token: self.token,
      amount: self.amount,
      share: self.share,
      end,
    }
  }

  // the issuer got it back, but it no longer exists
  fn destroyed(&self) -> Rest {
    Rest {
      holder: 0,
      ..self.rest(End::Destroyed)
    }
  }

  // takes an amount out of it, with its share
  fn split(&mut self, amount: i128) -> i128 {
    let share = part_of(self.share, amount, self.amount);
    self.amount = self.amount.saturating_sub(amount);
    self.share = self.share.saturating_sub(share);
    share
  }
}

// whole * part / all, rounded down, for a part of all
fn part_of(whole: i128, part: i128, all: i128) -> i128 {
  if let Some(product) = whole.checked_mul(part) {
    return product.checked_div(all).unwrap_or(0);
  }
  let [whole, part, all] = [whole, part, all].map(i128::unsigned_abs);
  i128::try_from(wide_part_of(whole, part, all)).unwrap_or(i128::MAX)
}

// the same for a product that no number holds: it is added up by the digits of
// the part, as times * all + rest, where the rest stays below all. That is less
// than half of what fits, and so is everything here
#[allow(clippy::arithmetic_side_effects)]
fn wide_part_of(whole: u128, part: u128, all: u128) -> u128 {
  let (times_more, rest_more) = (whole / all, whole % all);
  let (mut times, mut rest) = (0u128, 0u128);
  for digit in (0..128 - part.leading_zeros()).rev() {
    times *= 2;
    rest *= 2;
    if (part >> digit) & 1 == 1 {
      times += times_more;
      times += rest / all;
      rest %= all;
      rest += rest_more;
    }
    times += rest / all;
    rest %= all;
  }
  times
}

// what a holder sent since the money came, and how much of it is spoken for
#[derive(Default)]
struct Purse {
  lines: Vec<Line>,
  next: usize,
  used: i128,
  /// Set as long as the holder sends too much, and then there are no lines.
  crowd: Option<Crowd>,
}

// when a busy holder sent something, as far ahead as it takes to tell whether it
// still is busy after a later moment
struct Crowd {
  moments: VecDeque<Moment>,
  /// Up to where its list was read.
  at: Moment,
}

impl Purse {
  // spends up to an amount of a line, and says what that part became
  fn spend(&mut self, line: &Line, part: i128) -> i128 {
    let before = self.used;
    self.used = before.saturating_add(part);
    let Some(traded) = line.traded else {
      return part;
    };
    // as a difference of two sums, so that all parts add up to the whole
    let became = |upto| part_of(traded.amount, upto, line.amount);
    became(self.used).saturating_sub(became(before))
  }

  // the next transfer after a moment that still has room, and how much
  fn open(&mut self, after: Moment) -> Option<(Line, i128)> {
    while let Some(line) = self.lines.get(self.next) {
      let left = line.amount.saturating_sub(self.used);
      if line.moment > after && left > 0 {
        return Some((*line, left));
      }
      self.next = self.next.saturating_add(1);
      self.used = 0;
    }
    None
  }
}

/// Money that came to an address at one time or at several.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Arrived {
  pub holder: u32,
  pub token: u32,
  pub sums: Vec<Sum>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sum {
  pub moment: Moment,
  pub amount: i128,
  pub way: Way,
  /// Whether it is what a whole operation came to for its holder, who then
  /// spent nothing of it in there.
  pub is_joined: bool,
}

impl From<&Line> for Arrived {
  fn from(line: &Line) -> Self {
    Self {
      holder: line.party,
      token: line.token,
      sums: vec![Sum {
        moment: line.moment,
        amount: line.amount,
        way: line.way,
        is_joined: false,
      }],
    }
  }
}

/// Follows what arrived: at each stop the next payments and
/// trades of the same token count as this money, until it is used up. That is a
/// way to read them and no proof, because money has no marks. Fails when it is
/// not done in time.
pub fn follow(
  index: &Index,
  arrived: &Arrived,
  reach: Reach,
  is_exchange: &dyn Fn(&Address) -> bool,
  in_time: Instant,
) -> Result<Trail> {
  let mut trail = Trail::default();
  let joined = arrived.sums.iter().filter(|sum| sum.is_joined);
  let mut purses = Purses {
    source: Source {
      index,
      busy: reach.busy,
      is_exchange,
      counted: arrived.sums.iter().map(|sum| sum.moment).collect(),
      joined: joined.map(|sum| operation_of(&sum.moment)).collect(),
      first_holder: arrived.holder,
      left: reach.lines,
      in_time,
    },
    of_holders: HashMap::new(),
  };
  // the earliest parcel goes first and each step leads to a later moment, so
  // no parcel comes back and the loop ends
  let mut waiting = Waiting::default();
  // some contracts tell of a transfer of nothing, or of less
  for sum in arrived.sums.iter().filter(|sum| sum.amount > 0) {
    let parcel = Parcel {
      moment: sum.moment,
      holder: arrived.holder,
      token: arrived.token,
      amount: sum.amount,
      share: sum.amount,
      hop: 0,
    };
    if sum.way == Way::Destroyed {
      trail.rests.push(parcel.destroyed());
    } else {
      waiting.add(parcel);
    }
  }
  while let Some((_, mut parcel)) = waiting.0.pop_first() {
    let is_far = trail.steps.len() >= reach.steps || parcel.hop >= reach.hops;
    if is_far || purses.source.left == 0 {
      trail.rests.push(parcel.rest(End::Limit));
      continue;
    }
    let (purse, end) = match purses.of(&parcel)? {
      Stop::Here(end) => {
        trail.rests.push(parcel.rest(end));
        continue;
      }
      Stop::Later(purse, end) => (purse, end),
    };
    let hop = parcel.hop.saturating_add(1);
    while parcel.amount > 0
      && let Some((line, room)) = purse.open(parcel.moment)
    {
      let part = parcel.amount.min(room);
      let share = parcel.split(part);
      trail.steps.push(Step {
        line,
        part,
        share,
        hop,
      });
      let next = Parcel {
        moment: line.moment,
        holder: line.other,
        token: line.traded.map_or(line.token, |traded| traded.token),
        amount: purse.spend(&line, part),
        share,
        hop,
      };
      if line.way == Way::Destroyed {
        trail.rests.push(next.destroyed());
      } else if line.other > 0 {
        waiting.add(next);
      } else {
        trail.rests.push(next.rest(End::Pooled));
      }
    }
    if parcel.amount > 0 || parcel.share > 0 {
      trail.rests.push(parcel.rest(end));
    }
  }
  trail.merge();
  Ok(trail)
}

// a holder that mixes money has one purse for each transaction
type PurseKey = (u32, u32, Option<(u32, u32)>);

struct Purses<'a> {
  source: Source<'a>,
  of_holders: HashMap<PurseKey, Purse>,
}

enum Stop<'a> {
  Here(End),
  /// With the end of what is not spent.
  Later(&'a mut Purse, End),
}

impl Purses<'_> {
  fn of(&mut self, parcel: &Parcel) -> Result<Stop<'_>> {
    let holder = self.source.index.names.address(parcel.holder)?;
    if holder.is_some_and(|holder| (self.source.is_exchange)(&holder)) {
      return Ok(Stop::Here(End::Exchange));
    }
    let Moment { ledger, place, .. } = parcel.moment;
    let is_shared = match holder {
      Some(Address::Contract(_) | Address::Pool(_)) => true,
      Some(Address::Account(_)) | None => false,
    };
    // a contract mixes what it has, but what it passes on at once is this money
    let transaction = is_shared.then_some((ledger, place));
    let key = (parcel.holder, parcel.token, transaction);
    let purse = match self.of_holders.entry(key) {
      Entry::Occupied(known) => {
        let purse = known.into_mut();
        self.source.settle(purse, parcel)?;
        purse
      }
      Entry::Vacant(free) => free.insert(if is_shared {
        self.source.of_transaction(parcel)?
      } else {
        self.source.of_account(parcel)?
      }),
    };
    Ok(if purse.crowd.is_some() {
      Stop::Here(End::Busy)
    } else {
      Stop::Later(purse, if is_shared { End::Pooled } else { End::Kept })
    })
  }
}

fn operation_of(moment: &Moment) -> (u32, u32, u32) {
  (moment.ledger, moment.place, moment.operation)
}

// where a purse is filled from
struct Source<'a> {
  index: &'a Index,
  busy: usize,
  is_exchange: &'a dyn Fn(&Address) -> bool,
  /// Transfers that the trail starts with. When money comes back to who sent
  /// them, they must not count once more.
  counted: HashSet<Moment>,
  /// The same for whole operations of the first holder.
  joined: HashSet<(u32, u32, u32)>,
  first_holder: u32,
  /// How many more lines may be read.
  left: usize,
  in_time: Instant,
}

impl Source<'_> {
  fn after(&mut self, holder: u32, moment: Moment, most: usize) -> Result<Vec<Line>> {
    if Instant::now() >= self.in_time {
      return Err(Error::TooLate);
    }
    let lines = self.index.after(Side::Sent, holder, moment, most)?;
    // an empty answer costs something too
    self.left = self.left.saturating_sub(lines.len().max(1));
    Ok(lines)
  }

  fn is_spendable(&self, line: &Line, token: u32) -> bool {
    let is_joined =
      line.party == self.first_holder && self.joined.contains(&operation_of(&line.moment));
    line.token == token && !is_joined && !self.counted.contains(&line.moment)
  }

  fn purse(&self, mut lines: Vec<Line>, token: u32) -> Purse {
    lines.retain(|line| self.is_spendable(line, token));
    lines.shrink_to_fit();
    Purse {
      lines,
      ..Purse::default()
    }
  }

  fn of_account(&mut self, parcel: &Parcel) -> Result<Purse> {
    let lines = self.after(parcel.holder, parcel.moment, self.busy)?;
    if lines.len() < self.busy {
      return Ok(self.purse(lines, parcel.token));
    }
    Ok(Purse {
      crowd: Some(Crowd {
        at: lines.last().map_or(parcel.moment, |line| line.moment),
        moments: lines.iter().map(|line| line.moment).collect(),
      }),
      ..Purse::default()
    })
  }

  // what a contract passes on at once
  fn of_transaction(&mut self, parcel: &Parcel) -> Result<Purse> {
    let mut found = Vec::new();
    let mut at = parcel.moment;
    // each page starts behind the one before it, so this ends
    loop {
      let page = self.after(parcel.holder, at, AT_ONCE)?;
      let here = page.iter().take_while(|line| line.moment.is_with(&at));
      let count = here.clone().count();
      found.extend(here);
      match page.last() {
        Some(last) if count == AT_ONCE && self.left > 0 => at = last.moment,
        _ => break,
      }
    }
    Ok(self.purse(found, parcel.token))
  }

  // whoever was busy after an earlier moment may not be after a later one
  fn settle(&mut self, purse: &mut Purse, parcel: &Parcel) -> Result<()> {
    let Some(crowd) = &mut purse.crowd else {
      return Ok(());
    };
    while crowd
      .moments
      .front()
      .is_some_and(|moment| *moment <= parcel.moment)
    {
      crowd.moments.pop_front();
    }
    if crowd.moments.len() < self.busy {
      let at = crowd.at.max(parcel.moment);
      // a whole page, so that payment after payment does not read one line each
      let lines = self.after(parcel.holder, at, self.busy)?;
      crowd.at = lines.last().map_or(at, |line| line.moment);
      crowd.moments.extend(lines.iter().map(|line| line.moment));
    }
    if crowd.moments.len() < self.busy {
      *purse = self.of_account(parcel)?;
    }
    Ok(())
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::model::Token;
  use crate::transfers::sample::{FIRST, built, party, some_transfers, token, transfer};
  use crate::transfers::transfer::{Money, Transfer};
  use proptest::prelude::*;

  const LAST: u32 = FIRST + 11;
  const EXCHANGE: Address = Address::Account([99; 32]);

  // the parts of all transfers and the amounts and shares at all ends
  type Ends = BTreeMap<(Option<Address>, Token, End), (i128, i128)>;
  type Found = (BTreeMap<Moment, (i128, i128)>, Ends);

  fn soon() -> Instant {
    Instant::now() + std::time::Duration::from_secs(60)
  }

  struct Held {
    holder: Address,
    token: Token,
    since: Moment,
    amount: i128,
    share: i128,
  }

  // both halves of a product
  fn product(a: i128, b: i128) -> (u128, u128) {
    let halves = |it: i128| {
      (
        it.unsigned_abs() >> 64,
        it.unsigned_abs() & u128::from(u64::MAX),
      )
    };
    let ((a_high, a_low), (b_high, b_low)) = (halves(a), halves(b));
    let low = a_low * b_low;
    let middle = a_high * b_low + (low >> 64);
    let other = a_low * b_high + (middle & u128::from(u64::MAX));
    (
      a_high * b_high + (middle >> 64) + (other >> 64),
      (other << 64) | (low & u128::from(u64::MAX)),
    )
  }

  // the largest number of times that all fits into whole * part, by halving
  fn share_of(whole: i128, part: i128, all: i128) -> i128 {
    let (mut fits, mut too_many) = (0, whole + 1);
    while too_many - fits > 1 {
      let middle = fits + (too_many - fits) / 2;
      if product(middle, all) <= product(whole, part) {
        fits = middle;
      } else {
        too_many = middle;
      }
    }
    fits
  }

  // walks through all transfers once, and each takes from the oldest money
  // that its sender holds
  fn simple(transfers: &[Transfer], starts: &[&Transfer], busy: usize) -> Found {
    let (mut parts, mut ends) = Found::default();
    let is_busy = |holder: Address, since: Moment| {
      let sent = transfers.iter().filter(|it| it.from == Some(holder));
      matches!(holder, Address::Account(_)) && sent.filter(|it| it.moment > since).count() >= busy
    };
    let starting = starts.iter().filter(|start| start.received.amount > 0);
    for start in starting.clone().filter(|it| it.way == Way::Destroyed) {
      let Money { token, amount } = start.received;
      let end = ends.entry((None, token, End::Destroyed)).or_default();
      *end = (end.0 + amount, end.1 + amount);
    }
    let mut held: Vec<Held> = starting
      .filter(|it| it.way != Way::Destroyed)
      .map(|start| Held {
        holder: start.to.unwrap(),
        token: start.received.token,
        since: start.moment,
        amount: start.received.amount,
        share: start.received.amount,
      })
      .collect();
    let is_start = |transfer: &Transfer| starts.iter().any(|it| it.moment == transfer.moment);
    for transfer in transfers.iter().filter(|it| !is_start(it)) {
      held.sort_by_key(|money| money.since);
      let all = transfer.sent.amount;
      let (mut used, mut passed) = (0, 0);
      let mut arrived = (0, 0);
      for money in &mut held {
        let is_there = money.since < transfer.moment
          && Some(money.holder) == transfer.from
          && money.token == transfer.sent.token
          && !is_busy(money.holder, money.since)
          && (matches!(money.holder, Address::Account(_)) || money.since.is_with(&transfer.moment));
        let part = money.amount.min(all - used);
        if !is_there || part <= 0 {
          continue;
        }
        // rounded as the whole so far, like a clerk who keeps one sum
        let became = |upto: i128| {
          if transfer.sent == transfer.received {
            upto
          } else {
            transfer.received.amount * upto / all
          }
        };
        let amount = became(used + part) - became(used);
        let share = if money.share == money.amount {
          part
        } else {
          share_of(money.share, part, money.amount)
        };
        money.amount -= part;
        money.share -= share;
        used += part;
        passed += share;
        arrived = (arrived.0 + amount, arrived.1 + share);
      }
      if used > 0 {
        parts.insert(transfer.moment, (used, passed));
        let (amount, share) = arrived;
        let token = transfer.received.token;
        match transfer.to.filter(|_| transfer.way != Way::Destroyed) {
          Some(holder) => held.push(Held {
            holder,
            token,
            since: transfer.moment,
            amount,
            share,
          }),
          None => {
            let end = ends.entry((None, token, End::Destroyed)).or_default();
            *end = (end.0 + amount, end.1 + share);
          }
        }
      }
    }
    for money in held
      .into_iter()
      .filter(|money| money.amount > 0 || money.share > 0)
    {
      let is_account = matches!(money.holder, Address::Account(_));
      let end = match (is_account, is_busy(money.holder, money.since)) {
        (true, true) => End::Busy,
        (true, false) => End::Kept,
        (false, _) => End::Pooled,
      };
      let end = ends
        .entry((Some(money.holder), money.token, end))
        .or_default();
      *end = (end.0 + money.amount, end.1 + money.share);
    }
    (parts, ends)
  }

  fn trail(index: &Index, start: &Transfer, reach: Reach) -> Trail {
    trail_of(index, &[start], reach)
  }

  fn trail_of(index: &Index, starts: &[&Transfer], reach: Reach) -> Trail {
    let start = starts[0];
    let number = index.names.number(&start.to.unwrap()).unwrap().unwrap();
    let before = index
      .before(Side::Received, number, Moment::END, usize::MAX)
      .unwrap();
    let line = before
      .iter()
      .find(|line| line.moment == start.moment)
      .unwrap();
    let arrived = Arrived {
      sums: starts
        .iter()
        .map(|it| Sum {
          moment: it.moment,
          amount: it.received.amount,
          way: it.way,
          is_joined: false,
        })
        .collect(),
      ..Arrived::from(line)
    };
    let is_exchange = |address: &Address| *address == EXCHANGE;
    follow(index, &arrived, reach, &is_exchange, soon()).unwrap()
  }

  fn found(index: &Index, trail: &Trail) -> Found {
    let steps = trail
      .steps
      .iter()
      .map(|step| (step.line.moment, (step.part, step.share)));
    let rests = trail.rests.iter().map(|rest| {
      let holder = index.names.address(rest.holder).unwrap();
      let token = index.names.token(rest.token).unwrap();
      ((holder, token, rest.end), (rest.amount, rest.share))
    });
    let found: Found = (steps.collect(), rests.collect());
    assert_eq!(found.0.len(), trail.steps.len());
    assert_eq!(found.1.len(), trail.rests.len());
    found
  }

  proptest! {
    #[test]
    fn a_part_is_exact_for_numbers_of_any_size(
      whole in 0..i128::MAX,
      all in 1..i128::MAX,
      part in 0..i128::MAX,
      small in 0..120u32,
    ) {
      let (whole, all) = (whole >> (small / 2), (all >> small).max(1));
      let part = part % (all + 1);
      prop_assert_eq!(part_of(whole, part, all), share_of(whole, part, all));
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn money_goes_the_same_ways_as_in_a_simple_walk(
      transfers in some_transfers(),
      each in 1..13usize,
    ) {
      let folder = Folder::create();
      let index = built(&folder, &transfers, LAST, each);
      let starts = transfers.iter().filter(|transfer| transfer.to.is_some());
      for start in starts {
        let trail = trail(&index, start, Reach::default());
        prop_assert_eq!(found(&index, &trail), simple(&transfers, &[start], BUSY));
        let rests: i128 = trail.rests.iter().map(|rest| rest.share).sum();
        prop_assert_eq!(rests, start.received.amount.max(0));
      }
    }

    #[test]
    fn many_payments_are_followed_like_one_sum(
      transfers in some_transfers(),
      each in 1..13usize,
      busy in prop_oneof![Just(BUSY), 1..9usize],
    ) {
      let folder = Folder::create();
      let index = built(&folder, &transfers, LAST, each);
      let reach = Reach { busy, ..Reach::default() };
      let mut cards: HashMap<_, Vec<&Transfer>> = HashMap::new();
      for it in transfers.iter().filter(|it| it.from.is_some() && it.to.is_some()) {
        let card = (it.from, it.to, it.sent.token, it.received.token);
        cards.entry(card).or_default().push(it);
      }
      for starts in cards.values() {
        let trail = trail_of(&index, starts, reach);
        prop_assert_eq!(found(&index, &trail), simple(&transfers, starts, busy));
        let rests: i128 = trail.rests.iter().map(|rest| rest.share).sum();
        let wanted: i128 = starts.iter().map(|it| it.received.amount.max(0)).sum();
        prop_assert_eq!(rests, wanted);
      }
    }
  }

  #[test]
  fn a_trail_ends_where_it_has_to() {
    let mut transfers = vec![
      transfer(FIRST, 0, 0, 1, 10),
      transfer(FIRST + 1, 0, 1, 2, 7),
      transfer(FIRST + 2, 0, 2, 3, 20),
      transfer(FIRST + 3, 0, 3, 4, 2),
      // later than the money came into the contract
      transfer(FIRST + 4, 0, 4, 0, 2),
    ];
    let other = Money {
      token: token(1),
      amount: 5,
    };
    transfers.push(Transfer {
      sent: other,
      received: other,
      ..transfer(FIRST + 1, 1, 1, 3, 5)
    });
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 3);
    let rests = |reach| {
      let trail = trail(&index, &transfers[0], reach);
      let ends = found(&index, &trail).1.into_iter();
      let ends = ends.map(|((holder, _, end), (amount, _))| ((holder, end), amount));
      ends.collect::<BTreeMap<_, _>>()
    };
    let whole = Reach::default();
    let expected = [
      ((Some(party(1)), End::Kept), 3),
      ((Some(party(3)), End::Kept), 5),
      ((Some(party(4)), End::Pooled), 2),
    ];
    assert_eq!(rests(whole), BTreeMap::from(expected));
    let limited = [
      ((Some(party(1)), End::Kept), 3),
      ((Some(party(2)), End::Limit), 7),
    ];
    assert_eq!(rests(Reach { hops: 1, ..whole }), BTreeMap::from(limited));
    assert_eq!(rests(Reach { steps: 1, ..whole }), BTreeMap::from(limited));
    // the first receiver sends two payments of any token
    let busy = [((Some(party(1)), End::Busy), 10)];
    assert_eq!(rests(Reach { busy: 2, ..whole }), BTreeMap::from(busy));
    assert!(!trail(&index, &transfers[0], Reach { hops: 1, ..whole }).is_complete());
  }

  #[test]
  fn traded_money_goes_on_as_what_it_became() {
    let other = |amount| Money {
      token: token(1),
      amount,
    };
    let traded = |ledger, party, sent, amount| Transfer {
      way: Way::Trade,
      received: other(amount),
      ..transfer(ledger, 0, party, party, sent)
    };
    let transfers = [
      transfer(FIRST, 0, 0, 1, 10),
      traded(FIRST + 1, 1, 8, 101),
      traded(FIRST + 2, 1, 4, 7),
      Transfer {
        sent: other(100),
        received: other(100),
        ..transfer(FIRST + 3, 0, 1, 2, 0)
      },
    ];
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 12);
    let (parts, ends) = found(&index, &trail(&index, &transfers[0], Reach::default()));
    let parts: Vec<_> = parts.into_values().collect();
    assert_eq!(parts, [(8, 8), (2, 2), (100, 7)]);
    let expected = [
      ((Some(party(1)), token(1), End::Kept), (4, 3)),
      ((Some(party(2)), token(1), End::Kept), (100, 7)),
    ];
    assert_eq!(ends, BTreeMap::from(expected));
  }

  #[test]
  fn what_a_trail_reads_has_an_end() {
    // everybody pays a contract that sends much more at other times
    let count = 300u32;
    let mut transfers: Vec<Transfer> = (0..count)
      .map(|place| transfer(FIRST, place, 0, 4, 1))
      .collect();
    transfers.extend((0..count).map(|place| transfer(FIRST + 1, place, 4, 2, 1)));
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 12);
    let starts: Vec<&Transfer> = transfers.iter().take(300).collect();
    let ends = |lines| {
      let reach = Reach {
        lines,
        ..Reach::default()
      };
      let trail = trail_of(&index, &starts, reach);
      let ends = trail.rests.iter().map(|rest| (rest.end, rest.share));
      (ends.collect::<Vec<_>>(), trail.is_complete())
    };
    // one page for each of them, and nothing of what was sent later is kept
    let all = AT_ONCE * 300;
    assert_eq!(ends(all), (vec![(End::Pooled, 300)], true));
    let cut = vec![(End::Pooled, 100), (End::Limit, 200)];
    assert_eq!(ends(AT_ONCE * 100), (cut, false));
  }

  #[test]
  fn a_trail_gives_up_when_it_is_late() {
    let transfers = [transfer(FIRST, 0, 0, 1, 10)];
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 12);
    let line = index.before(Side::Received, 2, Moment::END, 1).unwrap()[0];
    let answer = follow(
      &index,
      &(&line).into(),
      Reach::default(),
      &|_| false,
      Instant::now(),
    );
    assert!(matches!(answer, Err(Error::TooLate)));
  }

  #[test]
  fn what_a_contract_passes_on_at_once_can_be_many_payments() {
    let mut transfers = vec![transfer(FIRST, 0, 0, 4, 100)];
    transfers.extend((1..=100).map(|event| {
      let it = transfer(FIRST, 0, 4, 2, 1);
      Transfer {
        moment: Moment { event, ..it.moment },
        ..it
      }
    }));
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 12);
    let trail = trail(&index, &transfers[0], Reach::default());
    assert_eq!(trail.steps.len(), 100);
    assert_eq!(trail.rests.len(), 1);
    assert_eq!(trail.rests[0].end, End::Kept);
  }

  #[test]
  fn an_exchange_is_an_end() {
    let to_exchange = Transfer {
      to: Some(EXCHANGE),
      ..transfer(FIRST + 1, 0, 1, 2, 4)
    };
    let from_exchange = Transfer {
      from: Some(EXCHANGE),
      ..transfer(FIRST + 2, 0, 1, 3, 4)
    };
    let transfers = [transfer(FIRST, 0, 0, 1, 10), to_exchange, from_exchange];
    let folder = Folder::create();
    let index = built(&folder, &transfers, LAST, 12);
    let (_, ends) = found(&index, &trail(&index, &transfers[0], Reach::default()));
    let token = token(0);
    let expected = [
      ((Some(party(1)), token, End::Kept), (6, 6)),
      ((Some(EXCHANGE), token, End::Exchange), (4, 4)),
    ];
    assert_eq!(ends, BTreeMap::from(expected));
  }
}
