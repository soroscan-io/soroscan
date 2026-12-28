//! A transaction in the form that the API gives it.

use indexmap::IndexMap;
use jiff::Timestamp;
use serde::Serialize;
use serde_json::value::RawValue;

use super::code::Check;
use super::contracts::{Known, Runs, Unit};
use super::failure::{HostError, Outcome, Sentences, name_of, words};
use super::operations::Memo;
use super::reading::{Call, Event, Reading, Transfer};
use crate::args::{hex, values_to_json};
use crate::error::Result;
use crate::extract::moment;
use crate::history::events::MovementKind;
use crate::history::model::{Address, Token};
use crate::history::sums::Total;

// every Stellar asset has as many
const ASSET_DECIMALS: u32 = 7;
const LONGEST_DESCRIPTION: usize = 240;

#[derive(Serialize)]
pub struct Answer {
  transaction_hash: String,
  inner_transaction_hash: Option<String>,
  ledger: u32,
  closed_at: Timestamp,
  succeeded: bool,
  failure: Option<FailureOut>,
  source_account: String,
  fee_account: String,
  fee_charged: String,
  memo: Option<Memo>,
  operations: Vec<OperationOut>,
  call: Option<CallOut>,
  transfers: Vec<TransferOut>,
  balance_changes: Vec<ChangeOut>,
  events: Vec<EventOut>,
  signatures: Vec<SignatureOut>,
}

#[derive(Serialize)]
struct FailureOut {
  reason: String,
  code: String,
  operation: Option<usize>,
  contract_error: Option<ContractErrorOut>,
}

#[derive(Serialize)]
struct ContractErrorOut {
  contract: Option<String>,
  code: String,
  name: Option<String>,
  description: Option<String>,
  message: Option<String>,
  values: Box<RawValue>,
}

#[derive(Serialize)]
struct OperationOut {
  #[serde(rename = "type")]
  kind: &'static str,
  source_account: String,
  result: Option<String>,
  details: Option<Box<RawValue>>,
}

#[derive(Serialize)]
struct CallOut {
  contract: String,
  function: String,
  args: Box<RawValue>,
  result: Option<Box<RawValue>>,
}

#[derive(Serialize)]
struct TransferOut {
  #[serde(rename = "type")]
  kind: &'static str,
  from: Option<String>,
  to: Option<String>,
  #[serde(flatten)]
  sum: SumOut,
  operation: usize,
}

#[derive(Serialize)]
struct ChangeOut {
  address: String,
  #[serde(flatten)]
  sum: SumOut,
}

#[derive(Serialize)]
struct SumOut {
  amount: Option<String>,
  amount_raw: Option<String>,
  decimals: Option<u32>,
  symbol: Option<String>,
  asset: Option<String>,
  contract: String,
}

#[derive(Serialize)]
struct EventOut {
  contract: String,
  topics: Box<RawValue>,
  data: Box<RawValue>,
}

#[derive(Serialize)]
struct SignatureOut {
  signer: Option<String>,
  #[serde(rename = "type")]
  kind: &'static str,
  post_quantum: Option<bool>,
}

fn raw(json: &str) -> Result<Box<RawValue>> {
  Ok(RawValue::from_string(json.to_owned())?)
}

impl Answer {
  pub fn new(reading: &Reading, known: &Known, sentences: &Sentences) -> Result<Self> {
    let outcomes = &reading.outcomes.operations;
    let operations = reading.operations.iter().enumerate();
    let operations = operations.map(|(at, operation)| OperationOut {
      kind: operation.kind,
      source_account: operation.source.clone(),
      result: outcomes.get(at).map(Outcome::name),
      details: operation.details.clone(),
    });
    let transfers = reading.transfers.iter();
    let transfers = transfers.map(|transfer| TransferOut {
      kind: match transfer.kind {
        MovementKind::Transfer => "transfer",
        MovementKind::Mint => "mint",
        MovementKind::Burn => "burn",
        MovementKind::Clawback => "clawback",
      },
      from: transfer.from.clone(),
      to: transfer.to.clone(),
      sum: SumOut::new(transfer, Some(transfer.amount), known),
      operation: transfer.operation,
    });
    let codes = reading.codes.iter();
    let checks = codes.filter_map(|hash| known.codes.get(hash));
    let checks: Vec<Check> = checks.flat_map(|code| code.checks.clone()).collect();
    let signatures = reading.signatures.iter().map(|signature| {
      let kind = signature.proof.kind(&checks);
      SignatureOut {
        signer: signature.signer.clone(),
        kind: kind.name(),
        post_quantum: kind.is_post_quantum(),
      }
    });
    Ok(Self {
      transaction_hash: hex(&reading.hash),
      inner_transaction_hash: reading.inner_hash.map(|hash| hex(&hash)),
      ledger: reading.ledger,
      closed_at: moment(reading.close_time)?,
      succeeded: reading.succeeded,
      failure: match reading.succeeded {
        true => None,
        false => Some(FailureOut::new(reading, known, sentences)?),
      },
      source_account: reading.source.clone(),
      fee_account: reading.fee_payer.clone(),
      fee_charged: reading.fee.to_string(),
      memo: reading.memo.clone(),
      operations: operations.collect(),
      call: reading.call.as_ref().map(CallOut::new).transpose()?,
      transfers: transfers.collect(),
      balance_changes: changes(&reading.transfers, known),
      events: reading
        .events
        .iter()
        .map(EventOut::new)
        .collect::<Result<_>>()?,
      signatures: signatures.collect(),
    })
  }
}

impl FailureOut {
  fn new(reading: &Reading, known: &Known, sentences: &Sentences) -> Result<Self> {
    let mut outcomes = (1..).zip(&reading.outcomes.operations);
    let Some((operation, refused)) = outcomes.find(|(_, outcome)| !outcome.is_success()) else {
      let code = &reading.outcomes.code;
      return Ok(Self {
        reason: sentences.of_transaction(code).to_owned(),
        code: name_of(code),
        operation: None,
        contract_error: None,
      });
    };
    let error = reading.host_error.as_ref();
    let error = error.filter(|_| refused.is_ended_by_host());
    let told = error.map(|error| told(error, reading, known, sentences));
    let (reason, contract_error) = match told {
      Some(told) => {
        let (reason, error) = told?;
        (reason, Some(error))
      }
      None => (sentences.of_operation(refused).to_owned(), None),
    };
    Ok(Self {
      reason,
      code: refused.name(),
      operation: Some(operation),
      contract_error,
    })
  }
}

fn told(
  error: &HostError,
  reading: &Reading,
  known: &Known,
  sentences: &Sentences,
) -> Result<(String, ContractErrorOut)> {
  let mut name = None;
  let mut description = None;
  let reason = match error.raised() {
    None => sentences.of_host(error).to_owned(),
    Some((contract, number)) => {
      let runs = known
        .contracts
        .get(&contract)
        .map(|contract| &contract.runs);
      let built_in = sentences.built_in(&error.code);
      let built_in = built_in.filter(|_| runs == Some(&Runs::Asset));
      // an upgrade can give the numbers new names, so only code counts that the
      // transaction named itself
      let own = match runs {
        Some(Runs::Code(hash)) if reading.codes.contains(hash) => {
          known.codes.get(hash).and_then(|code| code.error(number))
        }
        Some(Runs::Code(_) | Runs::Asset | Runs::Borrowed) | None => None,
      };
      if let Some(built_in) = built_in {
        name = Some(built_in.name.clone());
        format!("A token contract stopped it. {}", built_in.reason)
      } else if let Some(own) = own {
        name = Some(own.name.clone());
        description = Some(own.description.chars().take(LONGEST_DESCRIPTION).collect());
        let words = words(&own.name);
        format!("The contract stopped it with its own error: {words}.")
      } else {
        format!(
          "The contract stopped it with its own error, number {number}. Only the contract's \
           authors can say what that number means."
        )
      }
    }
  };
  // some words only repeat that a contract raised an error
  let is_told = !error.message.is_empty() && !error.message.starts_with("failing with");
  let contract = error.contract.map(Address::Contract);
  let error = ContractErrorOut {
    contract: contract.map(|contract| contract.to_string()),
    code: error.name(),
    name,
    description: description.filter(|text: &String| !text.is_empty()),
    message: is_told.then(|| error.message.clone()),
    values: raw(&values_to_json(&error.values)?)?,
  };
  Ok((reason, error))
}

impl CallOut {
  fn new(call: &Call) -> Result<Self> {
    Ok(Self {
      contract: call.contract.clone(),
      function: call.function.clone(),
      args: raw(&call.arguments)?,
      result: call.result.as_deref().map(raw).transpose()?,
    })
  }
}

impl EventOut {
  fn new(event: &Event) -> Result<Self> {
    Ok(Self {
      contract: event.contract.clone(),
      topics: raw(&event.topics)?,
      data: raw(&event.data)?,
    })
  }
}

impl SumOut {
  /// Without an amount it is larger than any balance can be.
  fn new(of: &Transfer, amount: Option<i128>, known: &Known) -> Self {
    let (asset, unit) = match of.token {
      Token::Contract(id) => {
        let contract = known.contracts.get(&id);
        (None, contract.and_then(|contract| contract.unit.clone()))
      }
      Token::Native | Token::Credit4 { .. } | Token::Credit12 { .. } => {
        let name = String::from_utf8_lossy(&of.token.name()).into_owned();
        let code = name.split('-').next().map(ToOwned::to_owned);
        let unit = Unit {
          decimals: ASSET_DECIMALS,
          symbol: code,
        };
        (Some(name), Some(unit))
      }
    };
    let decimals = unit.as_ref().map(|unit| unit.decimals);
    Self {
      amount: amount
        .zip(decimals)
        .map(|(raw, places)| decimal(raw, places)),
      amount_raw: amount.map(|raw| raw.to_string()),
      decimals,
      symbol: unit.and_then(|unit| unit.symbol),
      asset,
      contract: Address::Contract(of.contract).to_string(),
    }
  }
}

/// What each address gained and lost by all transfers, without those that
/// cancel out.
fn changes(transfers: &[Transfer], known: &Known) -> Vec<ChangeOut> {
  let mut totals: IndexMap<(&str, Token), (Total, &Transfer)> = IndexMap::new();
  for transfer in transfers {
    let amount = Total::from(transfer.amount);
    let sides = [(&transfer.from, amount.negated()), (&transfer.to, amount)];
    for (address, amount) in sides {
      if let Some(address) = address {
        let key = (address.as_str(), transfer.token);
        let (total, _) = totals.entry(key).or_insert((Total::default(), transfer));
        total.merge(amount);
      }
    }
  }
  let totals = totals.into_iter();
  let totals = totals.filter(|(_, (total, _))| *total != Total::default());
  let change = |((address, _), (total, transfer)): ((&str, Token), (Total, &Transfer))| ChangeOut {
    address: address.to_owned(),
    sum: SumOut::new(transfer, total.fitting(), known),
  };
  totals.map(change).collect()
}

/// A number of the smallest parts with the point where it belongs.
fn decimal(amount: i128, places: u32) -> String {
  let sign = if amount < 0 { "-" } else { "" };
  let digits = amount.unsigned_abs().to_string();
  let places = usize::try_from(places).unwrap_or(usize::MAX);
  let digits = format!("{digits:0>width$}", width = places.saturating_add(1));
  let (whole, fraction) = digits.split_at(digits.len().saturating_sub(places));
  match fraction.trim_end_matches('0') {
    "" => format!("{sign}{whole}"),
    fraction => format!("{sign}{whole}.{fraction}"),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn amounts_keep_every_digit() {
    for (raw, places, wanted) in [
      (0, 7, "0"),
      (1, 7, "0.0000001"),
      (-125_000_000, 7, "-12.5"),
      (30, 0, "30"),
      (-5, 1, "-0.5"),
      (i128::MIN, 38, "-1.70141183460469231731687303715884105728"),
      (i128::MAX, 0, "170141183460469231731687303715884105727"),
    ] {
      assert_eq!(decimal(raw, places), wanted);
    }
  }
}
