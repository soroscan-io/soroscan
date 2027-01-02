use stellar_xdr::{
  LedgerCloseMeta, LedgerEntry, LedgerEntryChange, LedgerEntryData, LedgerEntryExt,
  OperationResult, OperationResultTr, TransactionMeta,
};

use crate::error::{Error, Result, ledger_error};
use crate::extract::{is_success, operation_results, transactions};
use crate::history::events::{MovementKind, movement};
use crate::history::ledger::verify_known;
use crate::history::model::Address;
use crate::transfers::trades::Trades;
use crate::transfers::transfer::{Moment, Money, Transfer, Way};
use crate::verify::{header_entry, previous_hash};

/// The transfers of one ledger that passed its checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerTransfers {
  pub sequence: u32,
  pub hash: [u8; 32],
  pub previous_hash: [u8; 32],
  pub close_time: u64,
  /// In the order of their moments.
  pub transfers: Vec<Transfer>,
}

impl LedgerTransfers {
  pub fn read(sequence: u32, meta: &LedgerCloseMeta) -> Result<Self> {
    let hash = verify_known(sequence, meta)?;
    let mut transfers = Vec::new();
    for (place, (pair, meta)) in (0u32..).zip(transactions(meta)) {
      if !is_success(&pair.result.result) {
        continue;
      }
      let moment = Moment {
        place,
        ..Moment::before(sequence)
      };
      let results = operation_results(&pair.result.result);
      add_transaction(moment, results, meta, &mut transfers)
        .map_err(|error| ledger_error(sequence, format!("transaction {place}: {error}")))?;
    }
    Ok(Self {
      sequence,
      hash,
      previous_hash: previous_hash(meta),
      close_time: header_entry(meta).header.scp_value.close_time.0,
      transfers,
    })
  }
}

fn add_transaction(
  moment: Moment,
  results: &[OperationResult],
  meta: &TransactionMeta,
  out: &mut Vec<Transfer>,
) -> Result<()> {
  let TransactionMeta::V4(meta) = meta else {
    let reason = format!("meta {} lacks the events of its operations", meta.name());
    return Err(Error::Unexpected(reason));
  };
  if results.len() != meta.operations.len() {
    let reason = "its results and changes differ in number";
    return Err(Error::Unexpected(reason.to_owned()));
  }
  for (operation, (result, effects)) in (0u32..).zip(results.iter().zip(&meta.operations)) {
    let OperationResult::OpInner(result) = result else {
      let reason = "a successful operation has no result";
      return Err(Error::Unexpected(reason.to_owned()));
    };
    let Some(taken) = Taken::of(result) else {
      continue;
    };
    let moment = Moment {
      operation,
      ..moment
    };
    let events = effects.events.as_slice();
    let trades = match taken {
      Taken::Trades => Some(Trades::read(result, events, 0)?),
      Taken::Last => Some(Trades::read(result, events, 1)?),
      Taken::Each(_) | Taken::Claim => None,
    };
    let skipped = match taken {
      Taken::Trades => events.len(),
      Taken::Last => events.len().saturating_sub(1),
      Taken::Each(_) | Taken::Claim => 0,
    };
    if let Some(trades) = &trades {
      out.extend(trades.of_owners(moment));
    }
    if let (Taken::Trades, Some(trades)) = (taken, &trades) {
      out.extend(trades.of_taker(moment));
    }
    for (event, content) in (0u32..).zip(events).skip(skipped) {
      let Some(movement) = movement(content)? else {
        continue;
      };
      let taker = trades.as_ref().and_then(|trades| trades.taker);
      let from = match taken {
        Taken::Claim => maker(&effects.changes.0),
        Taken::Each(_) | Taken::Last | Taken::Trades => movement.from.or(taker),
      };
      // no event names the issuer, although it is he who pays or is paid
      let issuer = movement.token.issuer();
      let (from, to) = match movement.kind {
        MovementKind::Transfer => (from, movement.to),
        MovementKind::Mint => (from.or(issuer), movement.to),
        MovementKind::Burn | MovementKind::Clawback => (from, movement.to.or(issuer)),
      };
      let received = Money {
        token: movement.token,
        amount: movement.amount,
      };
      let paid = trades.as_ref().and_then(Trades::paid);
      if from != to || paid.is_some() {
        out.push(Transfer {
          moment: Moment { event, ..moment },
          way: match movement.kind {
            MovementKind::Transfer => taken.way(),
            MovementKind::Mint => Way::Issued,
            MovementKind::Burn | MovementKind::Clawback => Way::Destroyed,
          },
          from,
          to,
          sent: paid.unwrap_or(received),
          received,
        });
      }
    }
  }
  Ok(())
}

/// Which events of an operation moved money from one to another.
#[derive(Clone, Copy)]
enum Taken {
  Each(Way),
  /// Those before it are trades on the way.
  Last,
  /// None, because all of them belong to trades.
  Trades,
  /// The one event of a claim, which comes from a balance that is nobody.
  Claim,
}

impl Taken {
  // a claimable balance belongs to its maker until somebody claims it
  fn of(result: &OperationResultTr) -> Option<Self> {
    match result {
      OperationResultTr::ManageSellOffer(_)
      | OperationResultTr::ManageBuyOffer(_)
      | OperationResultTr::CreatePassiveSellOffer(_) => Some(Self::Trades),
      OperationResultTr::CreateClaimableBalance(_) => None,
      OperationResultTr::PathPaymentStrictReceive(_)
      | OperationResultTr::PathPaymentStrictSend(_) => Some(Self::Last),
      OperationResultTr::ClaimClaimableBalance(_) => Some(Self::Claim),
      OperationResultTr::Payment(_) => Some(Self::Each(Way::Payment)),
      OperationResultTr::CreateAccount(_) => Some(Self::Each(Way::CreateAccount)),
      OperationResultTr::AccountMerge(_) => Some(Self::Each(Way::AccountMerge)),
      OperationResultTr::LiquidityPoolDeposit(_) | OperationResultTr::LiquidityPoolWithdraw(_) => {
        Some(Self::Each(Way::Pool))
      }
      OperationResultTr::InvokeHostFunction(_) => Some(Self::Each(Way::Contract)),
      OperationResultTr::SetOptions(_)
      | OperationResultTr::ChangeTrust(_)
      | OperationResultTr::AllowTrust(_)
      | OperationResultTr::Inflation(_)
      | OperationResultTr::ManageData(_)
      | OperationResultTr::BumpSequence(_)
      | OperationResultTr::BeginSponsoringFutureReserves(_)
      | OperationResultTr::EndSponsoringFutureReserves(_)
      | OperationResultTr::RevokeSponsorship(_)
      | OperationResultTr::Clawback(_)
      | OperationResultTr::ClawbackClaimableBalance(_)
      | OperationResultTr::SetTrustLineFlags(_)
      | OperationResultTr::ExtendFootprintTtl(_)
      | OperationResultTr::RestoreFootprint(_) => Some(Self::Each(Way::Other)),
    }
  }

  fn way(self) -> Way {
    match self {
      Self::Each(way) => way,
      Self::Last => Way::PathPayment,
      Self::Claim => Way::Claim,
      Self::Trades => Way::Trade,
    }
  }
}

// a claimable balance does not say who made it, but its entry says who pays for
// it, and that is its maker unless somebody else took the cost
fn maker(changes: &[LedgerEntryChange]) -> Option<Address> {
  changes.iter().find_map(|change| match change {
    LedgerEntryChange::State(LedgerEntry {
      data: LedgerEntryData::ClaimableBalance(_),
      ext: LedgerEntryExt::V1(more),
      ..
    }) => more.sponsoring_id.0.as_ref().map(Address::from),
    LedgerEntryChange::State(_)
    | LedgerEntryChange::Created(_)
    | LedgerEntryChange::Updated(_)
    | LedgerEntryChange::Removed(_)
    | LedgerEntryChange::Restored(_) => None,
  })
}
