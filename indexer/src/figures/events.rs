//! What vaults with several places for their money told in ledgers of the past.

use stellar_strkey::Contract;
use stellar_xdr::{ContractEvent, ContractEventBody, LedgerCloseMeta, ScVal, TransactionMeta};

use super::model::Vault;
use super::read::{Names, spread};
use super::values::{amount, field};
use crate::error::{Result, ledger_error};
use crate::extract::{is_success, transactions};

/// What the last deposit or withdrawal of a ledger found in the vault. None
/// when the ledger has neither.
pub fn told(
  sequence: u32,
  ledger: &LedgerCloseMeta,
  contract: [u8; 32],
  names: &Names,
  share_decimals: Option<u32>,
) -> Result<Option<Vault>> {
  let mut last = None;
  for (pair, meta) in transactions(ledger) {
    let TransactionMeta::V4(meta) = meta else {
      let reason = format!("meta {} is of an older protocol", meta.name());
      return Err(ledger_error(sequence, reason));
    };
    if !is_success(&pair.result.result) {
      continue;
    }
    let events = meta
      .operations
      .iter()
      .flat_map(|operation| operation.events.iter());
    last = events
      .filter_map(|event| state(event, contract))
      .next_back()
      .or(last);
  }
  let Some((funds, shares)) = last else {
    return Ok(None);
  };
  let vault = amount(shares).and_then(|shares| spread(funds, names, shares, share_decimals));
  let failed = |reason| ledger_error(sequence, format!("{}: {reason}", Contract(contract)));
  vault.map(Some).map_err(failed)
}

fn state(event: &ContractEvent, contract: [u8; 32]) -> Option<(&ScVal, &ScVal)> {
  let ContractEventBody::V0(body) = &event.body;
  if event.contract_id.as_ref()?.0.0 != contract {
    return None;
  }
  let funds = field(&body.data, "total_managed_funds_before").ok()?;
  let shares = field(&body.data, "total_supply_before").ok()?;
  Some((funds, shares))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::lake::{decode, fixture};
  use serde_json::json;

  const SEQUENCE: u32 = 66_237_402;
  const VAULT: &str = "CB2U6PWS225PXWOAYGFIAWXYJBQHBWBQHEPC6NU2M257DKBRLBGMUPUZ";
  const PLACE: &str = "CDB2WMKQQNVZMEBY7Q7GZ5C7E7IAFSNMZ7GGVD6WKTCEWK7XOIAVZSAP";

  fn ledger() -> LedgerCloseMeta {
    let compressed = include_bytes!("../../tests/figures/66237402.xdr.zst");
    decode(SEQUENCE, compressed).unwrap()
  }

  fn vault() -> [u8; 32] {
    Contract::from_string(VAULT).unwrap().0
  }

  #[test]
  fn a_ledger_tells_what_a_deposit_found() {
    let names = Names::from([(PLACE.to_owned(), "A pool".to_owned())]);
    let told = told(SEQUENCE, &ledger(), vault(), &names, Some(7)).unwrap();
    assert_eq!(
      serde_json::to_value(told).unwrap(),
      json!({
        "asset": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
        "total": "227419456503", "shares": "222244453943", "share_decimals": 7, "strategy": null,
        "parts": [{"contract": PLACE, "name": "A pool", "amount": "227419456503", "paused": false, "is_known": false}],
        "idle": "0",
      })
    );
  }

  #[test]
  fn other_ledgers_and_other_contracts_say_nothing() {
    let names = Names::new();
    let other = told(SEQUENCE, &ledger(), [1; 32], &names, None);
    assert_eq!(other.unwrap(), None);
    let sequence = 65_633_432;
    let nothing = told(sequence, &fixture(sequence), vault(), &names, None);
    assert_eq!(nothing.unwrap(), None);
  }

  #[test]
  fn a_place_without_a_name_is_an_error() {
    let told = told(SEQUENCE, &ledger(), vault(), &Names::new(), None);
    assert!(told.is_err());
  }
}
