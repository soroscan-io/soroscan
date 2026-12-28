use std::fmt;

use foldhash::fast::RandomState;
use indexmap::IndexMap;
use stellar_xdr::{
  LedgerEntry, LedgerEntryChange, LedgerEntryChanges, LedgerEntryData, LiquidityPoolEntryBody,
  TrustLineAsset,
};

use crate::history::events::Movement;
use crate::history::flows::Flow;
use crate::history::model::{Address, Token};
use crate::history::sums::Total;

/// Somebody, and a token that they can hold.
pub type Holding = (Address, Token);

/// What happened to every balance in one ledger. Its events and fees tell it
/// and its changed entries show it, so each is a check of the other.
#[derive(Default)]
pub struct Book {
  pages: IndexMap<Holding, Page, RandomState>,
  // the last change waits here, because the next one is mostly of the same
  // balance and undoes it
  open: Option<(Holding, i128)>,
}

#[derive(Default)]
struct Page {
  flow: Flow,
  shown: i128,
}

/// A balance that its entries show to have changed by another amount than its
/// events and fees tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Difference {
  pub address: Address,
  pub token: Token,
  pub told: Total,
  pub shown: Total,
}

impl fmt::Display for Difference {
  fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
    let Self {
      address,
      token,
      told,
      shown,
    } = self;
    let token = String::from_utf8_lossy(&token.name()).into_owned();
    write!(
      out,
      "{address} {token}: events and fees tell a change of {told}, the entries show {shown}"
    )
  }
}

impl Book {
  pub fn count_movement(&mut self, movement: &Movement) {
    let (token, amount) = (movement.token, movement.amount);
    if let Some(from) = movement.from {
      let page = self.pages.entry((from, token)).or_default();
      page.flow.update(|sums| sums.sent.add(amount));
    }
    if let Some(to) = movement.to {
      let page = self.pages.entry((to, token)).or_default();
      page.flow.update(|sums| sums.received.add(amount));
    }
  }

  /// Every transaction counts, also when its payer lost nothing in the end.
  pub fn count_fee(&mut self, payer: Address, fee: i128) {
    let page = self.pages.entry((payer, Token::Native)).or_default();
    page.flow.update(|sums| sums.fees.add(fee));
  }

  pub fn count_changes(&mut self, changes: &LedgerEntryChanges) {
    for change in changes.0.iter() {
      match change {
        LedgerEntryChange::State(entry) => each_balance(entry, |holding, balance| {
          self.change(holding, i128::from(balance).saturating_neg());
        }),
        LedgerEntryChange::Created(entry) | LedgerEntryChange::Updated(entry) => {
          each_balance(entry, |holding, balance| {
            self.change(holding, balance.into())
          });
        }
        // the state before a removal was counted, and only what belongs to
        // contracts is ever restored
        LedgerEntryChange::Removed(_) | LedgerEntryChange::Restored(_) => {}
      }
    }
  }

  fn change(&mut self, holding: Holding, by: i128) {
    if let Some((last, sum)) = &mut self.open
      && *last == holding
    {
      *sum = sum.saturating_add(by);
      return;
    }
    self.settle();
    self.open = Some((holding, by));
  }

  fn settle(&mut self) {
    if let Some((holding, sum)) = self.open.take()
      && sum != 0
    {
      let page = self.pages.entry(holding).or_default();
      page.shown = page.shown.saturating_add(sum);
    }
  }

  /// All flows of the ledger, and the balances for which the two disagree.
  pub fn close(mut self) -> (Vec<(Holding, Flow)>, Vec<Difference>) {
    self.settle();
    let mut flows = Vec::with_capacity(self.pages.len());
    let mut differences = Vec::new();
    for ((address, token), page) in self.pages {
      let told = page.flow.sums().change();
      let shown = page.shown.into();
      if has_entry(&address, &token) && told != shown {
        differences.push(Difference {
          address,
          token,
          told,
          shown,
        });
      }
      if page.flow != Flow::default() {
        flows.push(((address, token), page.flow));
      }
    }
    (flows, differences)
  }
}

// What a contract holds can be archived and restored, and a token that is a
// contract keeps all its balances in a form of its own.
fn has_entry(address: &Address, token: &Token) -> bool {
  match (address, token) {
    (Address::Contract(_), _) | (_, Token::Contract(_)) => false,
    (
      Address::Account(_) | Address::Pool(_),
      Token::Native | Token::Credit4 { .. } | Token::Credit12 { .. },
    ) => true,
  }
}

fn each_balance(entry: &LedgerEntry, mut found: impl FnMut(Holding, i64)) {
  match &entry.data {
    LedgerEntryData::Account(account) => {
      let holding = (Address::from(&account.account_id), Token::Native);
      found(holding, account.balance);
    }
    LedgerEntryData::Trustline(line) => {
      let token = match &line.asset {
        TrustLineAsset::CreditAlphanum4(asset) => Token::from(asset),
        TrustLineAsset::CreditAlphanum12(asset) => Token::from(asset),
        TrustLineAsset::Native | TrustLineAsset::PoolShare(_) => return,
      };
      found((Address::from(&line.account_id), token), line.balance);
    }
    LedgerEntryData::LiquidityPool(pool) => {
      let LiquidityPoolEntryBody::LiquidityPoolConstantProduct(body) = &pool.body;
      let address = Address::from(&pool.liquidity_pool_id);
      let [first, second] = [&body.params.asset_a, &body.params.asset_b].map(Token::from);
      found((address, first), body.reserve_a);
      found((address, second), body.reserve_b);
    }
    LedgerEntryData::Offer(_)
    | LedgerEntryData::Data(_)
    | LedgerEntryData::ClaimableBalance(_)
    | LedgerEntryData::ContractData(_)
    | LedgerEntryData::ContractCode(_)
    | LedgerEntryData::ConfigSetting(_)
    | LedgerEntryData::Ttl(_) => {}
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::events::MovementKind;
  use crate::history::flows::FlowSums;
  use proptest::prelude::*;
  use std::collections::BTreeMap;
  use stellar_xdr::{
    AccountEntry, AccountId, AlphaNum4, Asset, AssetCode4, Hash,
    LiquidityPoolConstantProductParameters, LiquidityPoolEntry, LiquidityPoolEntryConstantProduct,
    PoolId, PublicKey, TrustLineEntry, Uint256,
  };

  const ACCOUNT: Address = Address::Account([1; 32]);
  const OTHER: Address = Address::Account([2; 32]);
  const POOL: Address = Address::Pool([3; 32]);
  const CONTRACT: Address = Address::Contract([4; 32]);
  const CREDIT: Token = Token::Credit4 {
    code: *b"ABCD",
    issuer: [5; 32],
  };
  const UNKNOWN: Token = Token::Contract([6; 32]);

  fn account_id(id: [u8; 32]) -> AccountId {
    AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(id)))
  }

  fn credit() -> AlphaNum4 {
    AlphaNum4 {
      asset_code: AssetCode4(*b"ABCD"),
      issuer: account_id([5; 32]),
    }
  }

  /// Balances, kept in entries that come with the first amount and go when
  /// nothing is left.
  #[derive(Default)]
  struct Entries(BTreeMap<Holding, i64>);

  impl Entries {
    fn entry(&self, address: Address, token: Token) -> Option<LedgerEntry> {
      let balance = |token| self.0.get(&(address, token)).copied();
      let data = match (address, token) {
        (Address::Contract(_), _) | (_, Token::Contract(_)) => return None,
        (Address::Account(id), Token::Native) => LedgerEntryData::Account(AccountEntry {
          account_id: account_id(id),
          balance: balance(token)?,
          ..AccountEntry::default()
        }),
        (Address::Account(id), _) => LedgerEntryData::Trustline(TrustLineEntry {
          account_id: account_id(id),
          asset: TrustLineAsset::CreditAlphanum4(credit()),
          balance: balance(token)?,
          ..TrustLineEntry::default()
        }),
        (Address::Pool(id), _) => {
          let reserves = [balance(Token::Native), balance(CREDIT)];
          reserves.iter().flatten().next()?;
          let [reserve_a, reserve_b] = reserves.map(Option::unwrap_or_default);
          let body = LiquidityPoolEntryConstantProduct {
            params: LiquidityPoolConstantProductParameters {
              asset_a: Asset::Native,
              asset_b: Asset::CreditAlphanum4(credit()),
              fee: 30,
            },
            reserve_a,
            reserve_b,
            ..LiquidityPoolEntryConstantProduct::default()
          };
          LedgerEntryData::LiquidityPool(LiquidityPoolEntry {
            liquidity_pool_id: PoolId(Hash(id)),
            body: LiquidityPoolEntryBody::LiquidityPoolConstantProduct(body),
          })
        }
      };
      Some(LedgerEntry {
        data,
        ..LedgerEntry::default()
      })
    }

    fn change(&mut self, address: Address, token: Token, by: i64) -> LedgerEntryChanges {
      let before = self.entry(address, token);
      let balance = self.0.entry((address, token)).or_default();
      *balance += by;
      if *balance == 0 {
        self.0.remove(&(address, token));
      }
      let changes = match (before, self.entry(address, token)) {
        (None, None) => vec![],
        (None, Some(after)) => vec![LedgerEntryChange::Created(after)],
        (Some(before), Some(after)) => {
          vec![
            LedgerEntryChange::State(before),
            LedgerEntryChange::Updated(after),
          ]
        }
        (Some(before), None) => {
          let key = before.to_key();
          vec![
            LedgerEntryChange::State(before),
            LedgerEntryChange::Removed(key),
          ]
        }
      };
      LedgerEntryChanges(changes.try_into().unwrap())
    }
  }

  fn transfer(from: Address, to: Address, token: Token, amount: i64) -> Movement {
    Movement {
      kind: MovementKind::Transfer,
      token,
      from: Some(from),
      to: Some(to),
      amount: amount.into(),
    }
  }

  fn close(
    movements: &[Movement],
    fees: &[(Address, i64)],
    changes: &[LedgerEntryChanges],
  ) -> (BTreeMap<Holding, FlowSums>, Vec<Difference>) {
    let mut book = Book::default();
    movements.iter().for_each(|one| book.count_movement(one));
    for (payer, fee) in fees {
      book.count_fee(*payer, (*fee).into());
    }
    changes.iter().for_each(|some| book.count_changes(some));
    let (flows, differences) = book.close();
    let flows = flows.iter().map(|(holding, flow)| (*holding, flow.sums()));
    (flows.collect(), differences)
  }

  #[test]
  fn an_account_can_come_and_go_within_a_ledger() {
    let mut entries = Entries::default();
    entries.change(OTHER, Token::Native, 1000);
    let movements = [
      transfer(OTHER, ACCOUNT, Token::Native, 50),
      transfer(OTHER, ACCOUNT, Token::Native, 10),
      transfer(ACCOUNT, OTHER, Token::Native, 57),
    ];
    let steps = [
      (OTHER, -50),
      (ACCOUNT, 50),
      (OTHER, -10),
      (ACCOUNT, 10),
      (ACCOUNT, -3),
      (ACCOUNT, -57),
      (OTHER, 57),
    ];
    let changes = steps.map(|(address, by)| entries.change(address, Token::Native, by));
    assert!(matches!(changes[1].0[0], LedgerEntryChange::Created(_)));
    assert!(matches!(changes[5].0[1], LedgerEntryChange::Removed(_)));

    let (flows, differences) = close(&movements, &[(ACCOUNT, 3)], &changes);
    assert_eq!(differences, []);
    let of_account = flows[&(ACCOUNT, Token::Native)];
    let tallies = [of_account.received, of_account.sent, of_account.fees];
    let numbers = tallies.map(|tally| (tally.count, tally.total.to_string()));
    let wanted = [(2, "60"), (1, "57"), (1, "3")];
    assert_eq!(
      numbers,
      wanted.map(|(count, total)| (count, total.to_owned()))
    );
  }

  #[test]
  fn a_payer_who_lost_nothing_counts_and_an_idle_balance_does_not() {
    let mut entries = Entries::default();
    entries.change(ACCOUNT, Token::Native, 9);
    // a change of something else shows the balance as well
    let idle = entries.change(ACCOUNT, Token::Native, 0);
    let (flows, differences) = close(&[], &[(OTHER, 0)], &[idle]);
    assert_eq!(differences, []);
    assert_eq!(Vec::from_iter(flows.keys()), [&(OTHER, Token::Native)]);
    assert_eq!(flows[&(OTHER, Token::Native)].fees.count, 1);
  }

  #[test]
  fn a_change_that_no_event_tells_is_a_difference() {
    let change = Entries::default().change(ACCOUNT, CREDIT, 7);
    let (flows, differences) = close(&[], &[], &[change]);
    assert!(flows.is_empty());
    let issuer = Address::Account([5; 32]);
    let wanted =
      format!("{ACCOUNT} ABCD-{issuer}: events and fees tell a change of 0, the entries show 7");
    assert_eq!(differences.len(), 1);
    assert_eq!(differences[0].to_string(), wanted);
  }

  prop_compose! {
    fn movement()(
      from in prop::option::of(prop::sample::select(vec![ACCOUNT, OTHER, POOL, CONTRACT])),
      to in prop::option::of(prop::sample::select(vec![ACCOUNT, OTHER, POOL, CONTRACT])),
      token in prop::sample::select(vec![Token::Native, CREDIT, UNKNOWN]),
      amount in 0i64..4,
    ) -> Movement {
      Movement { from, to, ..transfer(ACCOUNT, OTHER, token, amount) }
    }
  }

  proptest! {
    // small amounts, so that balances are often used up
    #[test]
    fn events_and_entries_agree_until_one_of_them_is_wrong(
      movements in prop::collection::vec(movement(), 1..20),
      fees in prop::collection::vec((prop::sample::select(vec![ACCOUNT, OTHER]), 0i64..4), 0..6),
      backward in any::<bool>(),
      wrong in any::<prop::sample::Index>(),
      by in prop_oneof![-9i128..0, 1i128..9],
    ) {
      let mut entries = Entries::default();
      let mut changes = Vec::new();
      let mut plain: BTreeMap<Holding, FlowSums> = BTreeMap::new();
      for (payer, fee) in &fees {
        changes.push(entries.change(*payer, Token::Native, -fee));
        plain.entry((*payer, Token::Native)).or_default().fees.add((*fee).into());
      }
      for Movement { from, to, token, amount, .. } in &movements {
        let plain_amount = i64::try_from(*amount).unwrap();
        if let Some(from) = from {
          changes.push(entries.change(*from, *token, -plain_amount));
          plain.entry((*from, *token)).or_default().sent.add(*amount);
        }
        if let Some(to) = to {
          changes.push(entries.change(*to, *token, plain_amount));
          plain.entry((*to, *token)).or_default().received.add(*amount);
        }
      }
      if backward {
        changes.reverse();
      }
      let (flows, differences) = close(&movements, &fees, &changes);
      prop_assert_eq!(&flows, &plain);
      prop_assert_eq!(differences, []);

      let mut movements = movements;
      let wrong = wrong.index(movements.len());
      movements[wrong].amount += by;
      let (_, differences) = close(&movements, &fees, &changes);
      let Movement { from, to, token, .. } = movements[wrong];
      let sides = [(from, -by), (to, by)];
      let wanted = sides.into_iter().filter_map(|(address, by)| {
        let address = address.filter(|_| from != to)?;
        has_entry(&address, &token).then(|| {
          let shown = plain[&(address, token)].change();
          let mut told = shown;
          told.add(by);
          (address, Difference { address, token, told, shown })
        })
      });
      let found = differences.into_iter().map(|difference| (difference.address, difference));
      prop_assert_eq!(BTreeMap::from_iter(found), BTreeMap::from_iter(wanted));
    }
  }
}
