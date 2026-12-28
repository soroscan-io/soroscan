use stellar_xdr::{
  ClaimAtom, ManageBuyOfferResult, ManageSellOfferResult, OperationResultTr,
  PathPaymentStrictReceiveResult, PathPaymentStrictSendResult,
};

use crate::history::model::{Address, Token};

/// One offer or pool that a trade used, seen from its owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Claim {
  pub seller: Address,
  pub sold: Token,
  pub amount_sold: i64,
  pub bought: Token,
  pub amount_bought: i64,
}

impl Claim {
  /// The network lists an offer without amounts when it only removes it,
  /// because its owner can no longer pay.
  pub fn is_trade(&self) -> bool {
    self.amount_sold != 0 || self.amount_bought != 0
  }
}

impl From<&ClaimAtom> for Claim {
  fn from(atom: &ClaimAtom) -> Self {
    match atom {
      ClaimAtom::V0(atom) => Self {
        seller: Address::Account(atom.seller_ed25519.0),
        sold: (&atom.asset_sold).into(),
        amount_sold: atom.amount_sold,
        bought: (&atom.asset_bought).into(),
        amount_bought: atom.amount_bought,
      },
      ClaimAtom::OrderBook(atom) => Self {
        seller: (&atom.seller_id).into(),
        sold: (&atom.asset_sold).into(),
        amount_sold: atom.amount_sold,
        bought: (&atom.asset_bought).into(),
        amount_bought: atom.amount_bought,
      },
      ClaimAtom::LiquidityPool(atom) => Self {
        seller: (&atom.liquidity_pool_id).into(),
        sold: (&atom.asset_sold).into(),
        amount_sold: atom.amount_sold,
        bought: (&atom.asset_bought).into(),
        amount_bought: atom.amount_bought,
      },
    }
  }
}

pub fn claims(result: &OperationResultTr) -> &[ClaimAtom] {
  match result {
    OperationResultTr::PathPaymentStrictReceive(PathPaymentStrictReceiveResult::Success(
      result,
    )) => &result.offers,
    OperationResultTr::PathPaymentStrictSend(PathPaymentStrictSendResult::Success(result)) => {
      &result.offers
    }
    // the network writes the result of a passive offer as one of a plain offer
    OperationResultTr::ManageSellOffer(ManageSellOfferResult::Success(result))
    | OperationResultTr::CreatePassiveSellOffer(ManageSellOfferResult::Success(result)) => {
      &result.offers_claimed
    }
    OperationResultTr::ManageBuyOffer(ManageBuyOfferResult::Success(result)) => {
      &result.offers_claimed
    }
    OperationResultTr::PathPaymentStrictReceive(_)
    | OperationResultTr::PathPaymentStrictSend(_)
    | OperationResultTr::ManageSellOffer(_)
    | OperationResultTr::CreatePassiveSellOffer(_)
    | OperationResultTr::ManageBuyOffer(_)
    | OperationResultTr::CreateAccount(_)
    | OperationResultTr::Payment(_)
    | OperationResultTr::SetOptions(_)
    | OperationResultTr::ChangeTrust(_)
    | OperationResultTr::AllowTrust(_)
    | OperationResultTr::AccountMerge(_)
    | OperationResultTr::Inflation(_)
    | OperationResultTr::ManageData(_)
    | OperationResultTr::BumpSequence(_)
    | OperationResultTr::CreateClaimableBalance(_)
    | OperationResultTr::ClaimClaimableBalance(_)
    | OperationResultTr::BeginSponsoringFutureReserves(_)
    | OperationResultTr::EndSponsoringFutureReserves(_)
    | OperationResultTr::RevokeSponsorship(_)
    | OperationResultTr::Clawback(_)
    | OperationResultTr::ClawbackClaimableBalance(_)
    | OperationResultTr::SetTrustLineFlags(_)
    | OperationResultTr::LiquidityPoolDeposit(_)
    | OperationResultTr::LiquidityPoolWithdraw(_)
    | OperationResultTr::InvokeHostFunction(_)
    | OperationResultTr::ExtendFootprintTtl(_)
    | OperationResultTr::RestoreFootprint(_) => &[],
  }
}
